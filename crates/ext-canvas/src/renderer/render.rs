// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use wgpu::PollType;

use crate::FillStyle;
use crate::fill_style;

use super::*;
pub struct CachedTextGpu {
    pub texture: wgpu::Texture,
    pub view: wgpu::TextureView,
    pub width: u32,
    pub height: u32,
    pub baseline_y: f32,
    pub x_offset: f32,
    pub ascent: f32,
    pub descent: f32,
    pub advance_width: f32,
}

pub struct Renderer {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pub pipeline: wgpu::RenderPipeline,
    pub clear_pipeline: wgpu::RenderPipeline,
    pub bind_group_layout: wgpu::BindGroupLayout,
    /// Multisampled color target.
    pub background: wgpu::Texture,
    pub background_view: wgpu::TextureView,
    pub resolve_target: wgpu::Texture,
    pub resolve_view: wgpu::TextureView,
    pub stencil_texture: wgpu::Texture,
    pub stencil_view: wgpu::TextureView,
    pub default_sampler: wgpu::Sampler,
    pub default_texture: wgpu::Texture,
    pub default_texture_view: wgpu::TextureView,
    pub default_gradient_buffer: wgpu::Buffer,
    pub uniform_pool: Vec<wgpu::Buffer>,
    pub uniform_cursor: usize,
    pub frame_vertex_data: Vec<u8>,
    pub frame_vertex_buffer: wgpu::Buffer,
    pub frame_vertex_capacity: u64,
    pub pending_clear_color: Option<wgpu::Color>,

    pub dimensions: Dimensions,
    pub commands: Vec<RenderCommand>,
    /// Cache of loaded textures by image resource ID
    pub texture_cache: std::collections::HashMap<u32, wgpu::Texture>,
    /// Bounded GPU texture cache for rendered text strings.
    pub text_texture_cache: lru::LruCache<crate::text::TextCacheKey, CachedTextGpu>,
    /// Current clipping path
    pub clip_path: Option<Path>,
    pub flip_v_next: bool,
    has_rendered: bool,
}

const U32_SIZE: u32 = std::mem::size_of::<u32>() as u32;

/// Multisample count for anti-aliasing.
pub const MSAA_SAMPLES: u32 = 4;

#[allow(dead_code)]
impl Renderer {
    pub fn create_stroke_data(
        &self,
        render_state: &RenderState,
        stroke_color: [f32; 4],
        stroke_width: f32,
    ) -> FillData {
        FillData {
            uniforms: Uniforms {
                color: [0.0, 0.0, 0.0, 0.0],
                gradient_start: (0.0, 0.0),
                gradient_end: (0.0, 0.0),
                fill_style: 0,
                global_alpha: render_state.global_alpha,
                radius_start: 0.0,
                radius_end: 0.0,
                stroke_color,
                stroke_width,
                is_stroke: 1,
                transform: transform_to_mat3(&render_state.transform),
                has_texture: 0,
                composite_operation: render_state.composite_operation as u32,
                shadow_blur: render_state.shadow_blur as f32,
                shadow_color: get_shadow_color(render_state),
                shadow_offset: (
                    render_state.shadow_offset_x as f32,
                    render_state.shadow_offset_y as f32,
                ),
                line_cap: line_cap_to_u32(&render_state.line_cap),
                line_join: line_join_to_u32(&render_state.line_join),
                miter_limit: render_state.miter_limit as f32,
                pattern_repetition: 0,
            },
            gradient: vec![],
        }
    }

    pub fn render_stroke_rect(
        &mut self,
        rect: Rect,
        render_state: &RenderState,
        _stroke_color: [f32; 4],
        stroke_width: f32,
    ) {
        let path = vec![
            Point {
                x: rect.start.x,
                y: rect.start.y,
            },
            Point {
                x: rect.end.x,
                y: rect.start.y,
            },
            Point {
                x: rect.end.x,
                y: rect.end.y,
            },
            Point {
                x: rect.start.x,
                y: rect.end.y,
            },
            Point {
                x: rect.start.x,
                y: rect.start.y,
            },
        ];
        self.render_polyline(path, render_state, stroke_width as f64);
    }
    pub fn new(
        device: wgpu::Device,
        queue: wgpu::Queue,
        format: wgpu::TextureFormat,
        dimensions: Dimensions,
    ) -> Self {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: None,
            source: wgpu::ShaderSource::Wgsl(std::borrow::Cow::from(SHADER2D)),
        });

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[Some(&bind_group_layout)],
            immediate_size: 0,
        });

        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&pipeline_layout),
            cache: None,
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: 4 * 4, // 4 floats (x, y, u, v)
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &[
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32x2,
                            offset: 0,
                            shader_location: 0,
                        },
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32x2,
                            offset: 8,
                            shader_location: 1,
                        },
                    ],
                })],
            },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState {
                        color: wgpu::BlendComponent {
                            src_factor: wgpu::BlendFactor::One,
                            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                            operation: wgpu::BlendOperation::Add,
                        },
                        alpha: wgpu::BlendComponent {
                            src_factor: wgpu::BlendFactor::One,
                            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                            operation: wgpu::BlendOperation::Add,
                        },
                    }),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                polygon_mode: wgpu::PolygonMode::Fill,
                unclipped_depth: false,
                conservative: false,
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24PlusStencil8,
                depth_write_enabled: Some(false),
                depth_compare: Some(wgpu::CompareFunction::Always),
                stencil: wgpu::StencilState {
                    front: wgpu::StencilFaceState {
                        compare: wgpu::CompareFunction::Equal,
                        fail_op: wgpu::StencilOperation::Keep,
                        depth_fail_op: wgpu::StencilOperation::Keep,
                        pass_op: wgpu::StencilOperation::Keep,
                    },
                    back: wgpu::StencilFaceState {
                        compare: wgpu::CompareFunction::Equal,
                        fail_op: wgpu::StencilOperation::Keep,
                        depth_fail_op: wgpu::StencilOperation::Keep,
                        pass_op: wgpu::StencilOperation::Keep,
                    },
                    read_mask: 0xff,
                    write_mask: 0xff,
                },
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: MSAA_SAMPLES,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview_mask: None,
        });

        let background = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Background (MSAA)"),
            dimension: wgpu::TextureDimension::D2,
            format,
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: dimensions.height,
                width: dimensions.width,
            },
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });

        let srgb_view_format = match format {
            wgpu::TextureFormat::Bgra8Unorm => Some(wgpu::TextureFormat::Bgra8UnormSrgb),
            wgpu::TextureFormat::Rgba8Unorm => Some(wgpu::TextureFormat::Rgba8UnormSrgb),
            _ => None,
        };
        let resolve_view_formats: &[wgpu::TextureFormat] = match &srgb_view_format {
            Some(f) => std::slice::from_ref(f),
            None => &[],
        };
        let resolve_target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Background (Resolve)"),
            dimension: wgpu::TextureDimension::D2,
            format,
            mip_level_count: 1,
            sample_count: 1,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: dimensions.height,
                width: dimensions.width,
            },
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: resolve_view_formats,
            texture_binding_view_dimension: None,
        });

        // Stencil texture sample count must match the color attachment's
        // sample count for every render pass that uses both.
        let stencil_texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Stencil"),
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth24PlusStencil8,
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: dimensions.height,
                width: dimensions.width,
            },
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });

        // Create default sampler for texture operations
        let default_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("Default Sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Nearest,
            ..Default::default()
        });

        // Create a default 1x1 white texture for when no texture is being used
        let default_texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Default Texture"),
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            mip_level_count: 1,
            sample_count: 1,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: 1,
                width: 1,
            },
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });

        // Initialize the default texture with white color
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &default_texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &[255u8, 255u8, 255u8, 255u8],
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4),
                rows_per_image: Some(1),
            },
            wgpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
        );

        let background_view = background.create_view(&Default::default());
        let resolve_view = resolve_target.create_view(&Default::default());
        let stencil_view = stencil_texture.create_view(&Default::default());
        let default_texture_view = default_texture.create_view(&Default::default());
        let default_gradient_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Default Gradient"),
            mapped_at_creation: false,
            size: 32,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::STORAGE,
        });
        let initial_vertex_capacity: u64 = 64 * 1024;
        let frame_vertex_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Frame Vertex Buffer"),
            mapped_at_creation: false,
            size: initial_vertex_capacity,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::VERTEX,
        });

        let clear_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Clear Pipeline"),
            layout: Some(&pipeline_layout),
            cache: None,
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: 4 * 4,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &[
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32x2,
                            offset: 0,
                            shader_location: 0,
                        },
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32x2,
                            offset: 8,
                            shader_location: 1,
                        },
                    ],
                })],
            },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24PlusStencil8,
                depth_write_enabled: Some(false),
                depth_compare: Some(wgpu::CompareFunction::Always),
                stencil: wgpu::StencilState {
                    front: wgpu::StencilFaceState {
                        compare: wgpu::CompareFunction::Equal,
                        fail_op: wgpu::StencilOperation::Keep,
                        depth_fail_op: wgpu::StencilOperation::Keep,
                        pass_op: wgpu::StencilOperation::Keep,
                    },
                    back: wgpu::StencilFaceState {
                        compare: wgpu::CompareFunction::Equal,
                        fail_op: wgpu::StencilOperation::Keep,
                        depth_fail_op: wgpu::StencilOperation::Keep,
                        pass_op: wgpu::StencilOperation::Keep,
                    },
                    read_mask: 0xFF,
                    write_mask: 0x00,
                },
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: MSAA_SAMPLES,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview_mask: None,
        });

        Self {
            device,
            queue,
            pipeline,
            clear_pipeline,
            bind_group_layout,
            background,
            background_view,
            resolve_target,
            resolve_view,
            stencil_texture,
            stencil_view,
            default_sampler,
            default_texture,
            default_texture_view,
            default_gradient_buffer,
            uniform_pool: Vec::with_capacity(64),
            uniform_cursor: 0,
            frame_vertex_data: Vec::with_capacity(initial_vertex_capacity as usize),
            frame_vertex_buffer,
            frame_vertex_capacity: initial_vertex_capacity,
            pending_clear_color: None,
            dimensions,
            commands: vec![],
            texture_cache: std::collections::HashMap::new(),
            text_texture_cache: lru::LruCache::new(std::num::NonZeroUsize::new(256).unwrap()),
            clip_path: None,
            flip_v_next: false,
            has_rendered: false,
        }
    }

    pub fn render_all(&mut self) {
        // Keep the last frame when re-rendering an already-finalized canvas
        if self.commands.is_empty() && self.pending_clear_color.is_none() && self.has_rendered {
            return;
        }

        if !self.frame_vertex_data.is_empty() {
            let needed = self.frame_vertex_data.len() as u64;
            if needed > self.frame_vertex_capacity {
                let new_cap = needed.next_power_of_two().max(64 * 1024);
                self.frame_vertex_buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("Frame Vertex Buffer"),
                    mapped_at_creation: false,
                    size: new_cap,
                    usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::VERTEX,
                });
                self.frame_vertex_capacity = new_cap;
            }
            self.queue
                .write_buffer(&self.frame_vertex_buffer, 0, &self.frame_vertex_data);
        }

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });

        // If there's a clipping path, first render it to the stencil buffer
        if let Some(ref clip_path) = self.clip_path.clone() {
            self.render_clip_to_stencil(&mut encoder, clip_path);
        }

        let clear_color = self.pending_clear_color.take();
        let color_load = if let Some(color) = clear_color {
            wgpu::LoadOp::Clear(color)
        } else if self.has_rendered {
            wgpu::LoadOp::Load
        } else {
            wgpu::LoadOp::Clear(wgpu::Color {
                r: 1.0,
                g: 1.0,
                b: 1.0,
                a: 1.0,
            })
        };

        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.background_view,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: color_load,
                        store: wgpu::StoreOp::Store,
                    },
                    resolve_target: Some(&self.resolve_view),
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.stencil_view,
                    depth_ops: None,
                    stencil_ops: Some(wgpu::Operations {
                        // Fresh stencil contents are undefined; clear them when there's no clip path
                        load: if self.clip_path.is_some() {
                            wgpu::LoadOp::Load
                        } else {
                            wgpu::LoadOp::Clear(0)
                        },
                        store: wgpu::StoreOp::Store,
                    }),
                }),
                occlusion_query_set: None,
                timestamp_writes: None,
                multiview_mask: None,
            });

            if !self.commands.is_empty() {
                pass.set_pipeline(&self.pipeline);
                pass.set_stencil_reference(if self.clip_path.is_some() { 1 } else { 0 });
                pass.set_vertex_buffer(0, self.frame_vertex_buffer.slice(..));

                let mut using_clear = false;
                for command in &self.commands {
                    if command.is_clear != using_clear {
                        pass.set_pipeline(if command.is_clear {
                            &self.clear_pipeline
                        } else {
                            &self.pipeline
                        });
                        using_clear = command.is_clear;
                    }
                    pass.set_bind_group(0, &command.bind_group, &[]);
                    pass.draw(
                        command.first_vertex..command.first_vertex + command.length,
                        0..1,
                    );
                }
            }
        }

        self.queue.submit([encoder.finish()]);
        self.has_rendered = true;

        // Retaining submitted commands would replay old draws and accumulate GPU resources.
        self.commands.clear();
        self.frame_vertex_data.clear();
        self.uniform_cursor = 0;
    }

    /// Drop pending work and reset the bitmap to transparent black (CanvasRenderingContext2D.reset()).
    pub fn reset_bitmap(&mut self) {
        self.commands.clear();
        self.frame_vertex_data.clear();
        self.uniform_cursor = 0;
        self.pending_clear_color = None;
        self.clip_path = None;

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        {
            let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Canvas reset"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.background_view,
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                    resolve_target: Some(&self.resolve_view),
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.stencil_view,
                    depth_ops: None,
                    stencil_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(0),
                        store: wgpu::StoreOp::Store,
                    }),
                }),
                occlusion_query_set: None,
                timestamp_writes: None,
                multiview_mask: None,
            });
        }
        self.queue.submit([encoder.finish()]);
        self.has_rendered = true;
    }

    pub fn create_bitmap(&mut self) -> Vec<u8> {
        // Calculate bytes per row with proper alignment
        let bytes_per_pixel = U32_SIZE; // 4 bytes per pixel for RGBA
        let unpadded_bytes_per_row = self.dimensions.width * bytes_per_pixel;
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let padded_bytes_per_row = unpadded_bytes_per_row.div_ceil(align) * align;

        // Create a new buffer with the correct size to accommodate padding
        let padded_buffer_size =
            (padded_bytes_per_row * self.dimensions.height) as wgpu::BufferAddress;
        let result_buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Bitmap"),
            mapped_at_creation: false,
            size: padded_buffer_size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        });

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });

        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                aspect: wgpu::TextureAspect::All,
                mip_level: 0,
                texture: &self.resolve_target,
                origin: wgpu::Origin3d::ZERO,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &result_buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    bytes_per_row: Some(padded_bytes_per_row),
                    rows_per_image: Some(self.dimensions.height),
                    offset: 0,
                },
            },
            wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: self.dimensions.height,
                width: self.dimensions.width,
            },
        );

        self.queue.submit([encoder.finish()]);

        let data = {
            let buffer_slice = result_buffer.slice(..);
            // map buffer for reading (callback-based API)
            buffer_slice.map_async(wgpu::MapMode::Read, |_| {});
            // poll until mapping is ready
            self.device
                .poll(PollType::Wait {
                    submission_index: None,
                    timeout: None,
                })
                .unwrap();
            let mapped_data = buffer_slice
                .get_mapped_range()
                .expect("mapped bitmap readback buffer");

            // Remove row padding directly from the mapped view.
            let mut unpadded_data =
                Vec::with_capacity((unpadded_bytes_per_row * self.dimensions.height) as usize);
            for row in 0..self.dimensions.height {
                let row_start = (row * padded_bytes_per_row) as usize;
                let row_end = row_start + (unpadded_bytes_per_row as usize);
                unpadded_data.extend_from_slice(&mapped_data[row_start..row_end]);
            }
            unpadded_data
        };
        result_buffer.unmap();

        data
    }

    pub fn create_render_command(&mut self, data: RenderData) {
        self.create_render_command_with_texture(data, None);
    }

    pub fn create_render_command_with_texture(
        &mut self,
        data: RenderData,
        texture: Option<&wgpu::Texture>,
    ) {
        // Create texture view from texture if provided
        let texture_view = texture.map(|t| t.create_view(&Default::default()));
        self.create_render_command_with_texture_view(data, texture_view);
    }

    fn next_uniform_buffer(&mut self) -> &wgpu::Buffer {
        let idx = self.uniform_cursor;
        if idx >= self.uniform_pool.len() {
            let buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Uniforms"),
                mapped_at_creation: false,
                size: 192,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::UNIFORM,
            });
            self.uniform_pool.push(buf);
        }
        self.uniform_cursor += 1;
        &self.uniform_pool[idx]
    }

    pub fn create_render_command_with_texture_view(
        &mut self,
        data: RenderData,
        texture_view: Option<wgpu::TextureView>,
    ) {
        let first_vertex = (self.frame_vertex_data.len() / 16) as u32;
        self.frame_vertex_data.reserve(data.vertex.len() * 16);
        for coord in &data.vertex {
            self.frame_vertex_data
                .extend_from_slice(&coord.0.to_ne_bytes());
            self.frame_vertex_data
                .extend_from_slice(&coord.1.to_ne_bytes());
            self.frame_vertex_data
                .extend_from_slice(&0.0f32.to_ne_bytes());
            self.frame_vertex_data
                .extend_from_slice(&0.0f32.to_ne_bytes());
        }

        let uniform_bytes = data.fill_data.uniforms.encode_gpu();
        let has_gradient = !data.fill_data.gradient.is_empty();
        let custom_gradient = if has_gradient {
            let gradient_len = 32 * data.fill_data.gradient.len() as u64;
            let buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Gradient"),
                mapped_at_creation: false,
                size: gradient_len,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::STORAGE,
            });
            self.queue
                .write_buffer(&buf, 0, &data.fill_data.gradient.encode_gpu());
            Some(buf)
        } else {
            None
        };

        let _ = self.next_uniform_buffer();
        let uniform_idx = self.uniform_cursor - 1;
        self.queue
            .write_buffer(&self.uniform_pool[uniform_idx], 0, &uniform_bytes);

        let gradient_ref = custom_gradient
            .as_ref()
            .unwrap_or(&self.default_gradient_buffer);
        let tex_view_ref = texture_view.as_ref().unwrap_or(&self.default_texture_view);

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.uniform_pool[uniform_idx],
                        offset: 0,
                        size: None,
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: gradient_ref,
                        offset: 0,
                        size: None,
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.default_sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(tex_view_ref),
                },
            ],
        });

        self.commands.push(RenderCommand {
            first_vertex,
            bind_group,
            length: data.length,
            is_clear: false,
        });
    }

    pub fn create_fill_data(&self, render_state: &RenderState) -> FillData {
        let tx = |p: (f32, f32)| -> (f32, f32) {
            let tp = transform_point(
                &Point {
                    x: p.0 as f64,
                    y: p.1 as f64,
                },
                &render_state.transform,
            );
            (tp.x as f32, tp.y as f32)
        };
        match &render_state.fill_style {
            FillStyle::Color { r, g, b, a } => FillData {
                uniforms: Uniforms {
                    color: [*r, *g, *b, *a],
                    gradient_start: (0.0, 0.0),
                    gradient_end: (0.0, 0.0),
                    fill_style: 0,
                    global_alpha: render_state.global_alpha,
                    radius_start: 0.0,
                    radius_end: 0.0,
                    stroke_color: [0.0, 0.0, 0.0, 0.0],
                    stroke_width: 0.0,
                    is_stroke: 0,
                    transform: transform_to_mat3(&render_state.transform),
                    has_texture: 0,
                    composite_operation: render_state.composite_operation as u32,
                    shadow_blur: render_state.shadow_blur as f32,
                    shadow_color: get_shadow_color(render_state),
                    shadow_offset: (
                        render_state.shadow_offset_x as f32,
                        render_state.shadow_offset_y as f32,
                    ),
                    line_cap: line_cap_to_u32(&render_state.line_cap),
                    line_join: line_join_to_u32(&render_state.line_join),
                    miter_limit: render_state.miter_limit as f32,
                    pattern_repetition: 0,
                },
                gradient: vec![],
            },
            FillStyle::LinearGradient(gradient) => FillData {
                uniforms: Uniforms {
                    color: [0.0, 0.0, 0.0, 0.0],
                    gradient_start: tx(gradient.start),
                    gradient_end: tx(gradient.end),
                    fill_style: 1,
                    global_alpha: render_state.global_alpha,
                    radius_start: 0.0,
                    radius_end: 0.0,
                    stroke_color: [0.0, 0.0, 0.0, 0.0],
                    stroke_width: 0.0,
                    is_stroke: 0,
                    transform: transform_to_mat3(&render_state.transform),
                    has_texture: 0,
                    composite_operation: render_state.composite_operation as u32,
                    shadow_blur: render_state.shadow_blur as f32,
                    shadow_color: get_shadow_color(render_state),
                    shadow_offset: (
                        render_state.shadow_offset_x as f32,
                        render_state.shadow_offset_y as f32,
                    ),
                    line_cap: line_cap_to_u32(&render_state.line_cap),
                    line_join: line_join_to_u32(&render_state.line_join),
                    miter_limit: render_state.miter_limit as f32,
                    pattern_repetition: 0,
                },
                gradient: gradient.color_stops.clone(),
            },
            FillStyle::RadialGradient(gradient) => FillData {
                uniforms: Uniforms {
                    color: [0.0, 0.0, 0.0, 0.0],
                    gradient_start: tx(gradient.start),
                    gradient_end: tx(gradient.end),
                    fill_style: 2,
                    global_alpha: render_state.global_alpha,
                    radius_start: gradient.start_radius,
                    radius_end: gradient.end_radius,
                    stroke_color: [0.0, 0.0, 0.0, 0.0],
                    stroke_width: 0.0,
                    is_stroke: 0,
                    transform: transform_to_mat3(&render_state.transform),
                    has_texture: 0,
                    composite_operation: render_state.composite_operation as u32,
                    shadow_blur: render_state.shadow_blur as f32,
                    shadow_color: get_shadow_color(render_state),
                    shadow_offset: (
                        render_state.shadow_offset_x as f32,
                        render_state.shadow_offset_y as f32,
                    ),
                    line_cap: line_cap_to_u32(&render_state.line_cap),
                    line_join: line_join_to_u32(&render_state.line_join),
                    miter_limit: render_state.miter_limit as f32,
                    pattern_repetition: 0,
                },
                gradient: gradient.color_stops.clone(),
            },
            FillStyle::ConicGradient(gradient) => FillData {
                uniforms: Uniforms {
                    color: [0.0, 0.0, 0.0, 0.0],
                    gradient_start: tx(gradient.center),
                    gradient_end: (0.0, 0.0),
                    fill_style: 3,
                    global_alpha: render_state.global_alpha,
                    radius_start: gradient.start_angle,
                    radius_end: 0.0,
                    stroke_color: [0.0, 0.0, 0.0, 0.0],
                    stroke_width: 0.0,
                    is_stroke: 0,
                    transform: transform_to_mat3(&render_state.transform),
                    has_texture: 0,
                    composite_operation: render_state.composite_operation as u32,
                    shadow_blur: render_state.shadow_blur as f32,
                    shadow_color: get_shadow_color(render_state),
                    shadow_offset: (
                        render_state.shadow_offset_x as f32,
                        render_state.shadow_offset_y as f32,
                    ),
                    line_cap: line_cap_to_u32(&render_state.line_cap),
                    line_join: line_join_to_u32(&render_state.line_join),
                    miter_limit: render_state.miter_limit as f32,
                    pattern_repetition: 0,
                },
                gradient: gradient.color_stops.clone(),
            },
            FillStyle::Pattern { repetition, .. } => {
                // Pattern uses fill_style = 4 and has_texture = 1
                let repetition_mode = match repetition {
                    fill_style::PatternRepetition::Repeat => 0,
                    fill_style::PatternRepetition::RepeatX => 1,
                    fill_style::PatternRepetition::RepeatY => 2,
                    fill_style::PatternRepetition::NoRepeat => 3,
                };

                FillData {
                    uniforms: Uniforms {
                        color: [1.0, 1.0, 1.0, 1.0], // White to not tint the pattern
                        gradient_start: (0.0, 0.0),
                        gradient_end: (0.0, 0.0),
                        fill_style: 4,
                        global_alpha: render_state.global_alpha,
                        radius_start: 0.0,
                        radius_end: 0.0,
                        stroke_color: [0.0, 0.0, 0.0, 0.0],
                        stroke_width: 0.0,
                        is_stroke: 0,
                        transform: transform_to_mat3(&render_state.transform),
                        has_texture: 1,
                        composite_operation: render_state.composite_operation as u32,
                        shadow_blur: render_state.shadow_blur as f32,
                        shadow_color: get_shadow_color(render_state),
                        shadow_offset: (
                            render_state.shadow_offset_x as f32,
                            render_state.shadow_offset_y as f32,
                        ),
                        line_cap: line_cap_to_u32(&render_state.line_cap),
                        line_join: line_join_to_u32(&render_state.line_join),
                        miter_limit: render_state.miter_limit as f32,
                        pattern_repetition: repetition_mode,
                    },
                    gradient: vec![],
                }
            }
        }
    }

    pub fn save_as_png(&mut self, path: &str) -> Result<(), Box<dyn std::error::Error>> {
        let img = self.snapshot_as_image()?;
        img.save(path)?;
        Ok(())
    }

    pub fn snapshot_as_image(&mut self) -> Result<image::RgbaImage, Box<dyn std::error::Error>> {
        let mut pixel_data = self.create_bitmap();
        // wgpu typically produces BGRA on swapchain textures; convert to
        // RGBA and unpremultiply in the same pass.
        for chunk in pixel_data.as_chunks_mut::<4>().0 {
            let b = chunk[0] as u32;
            let g = chunk[1] as u32;
            let r = chunk[2] as u32;
            let a = chunk[3] as u32;
            if a == 0 {
                // Spec: transparent pixels have no defined rgb — zero.
                chunk.copy_from_slice(&[0, 0, 0, 0]);
            } else if a == 255 {
                // Fast path for opaque: no division needed.
                chunk.copy_from_slice(&[r as u8, g as u8, b as u8, 255]);
            } else {
                // Unpremultiply with round-to-nearest. Clamp at 255 so
                // accumulated floating-point error in the blend doesn't
                // push a channel over the top.
                let unr = ((r * 255 + a / 2) / a).min(255) as u8;
                let ung = ((g * 255 + a / 2) / a).min(255) as u8;
                let unb = ((b * 255 + a / 2) / a).min(255) as u8;
                chunk.copy_from_slice(&[unr, ung, unb, a as u8]);
            }
        }
        image::RgbaImage::from_raw(self.dimensions.width, self.dimensions.height, pixel_data)
            .ok_or_else(|| "Failed to create image from pixel data".into())
    }

    /// Encode the current framebuffer as a PNG into an in-memory buffer.
    pub fn encode_as_png(&mut self) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
        use image::ImageEncoder;
        let img = self.snapshot_as_image()?;
        let mut out = Vec::new();
        image::codecs::png::PngEncoder::new(&mut out).write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgba8,
        )?;
        Ok(out)
    }

    /// Encode the current framebuffer as a JPEG into an in-memory buffer.
    /// `quality` is in [1..=100]; caller clamps before passing.
    pub fn encode_as_jpeg(&mut self, quality: u8) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
        let img = self.snapshot_as_image()?;
        let mut rgb = Vec::with_capacity((img.width() * img.height() * 3) as usize);
        for pixel in img.pixels() {
            let a = pixel[3] as u16;
            rgb.push(((pixel[0] as u16 * a + 127) / 255) as u8);
            rgb.push(((pixel[1] as u16 * a + 127) / 255) as u8);
            rgb.push(((pixel[2] as u16 * a + 127) / 255) as u8);
        }
        let mut out = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
        encoder.encode(
            &rgb,
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgb8,
        )?;
        Ok(out)
    }

    pub fn render_rect(&mut self, rect: Rect, render_state: &RenderState) {
        if self.clip_path.is_none()
            && render_state.transform == [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
            && render_state.global_alpha >= 1.0
            && render_state.composite_operation == CompositeOperation::SourceOver
            && render_state.shadow_blur == 0.0
            && rect.start.x <= 0.0
            && rect.start.y <= 0.0
            && rect.end.x >= self.dimensions.width as f64
            && rect.end.y >= self.dimensions.height as f64
            && let FillStyle::Color { r, g, b, a } = render_state.fill_style
            && a >= 1.0
        {
            self.commands.clear();
            self.frame_vertex_data.clear();
            self.uniform_cursor = 0;
            self.pending_clear_color = Some(wgpu::Color {
                r: r as f64,
                g: g as f64,
                b: b as f64,
                a: 1.0,
            });
            return;
        }

        let fill_data = self.create_fill_data(render_state);

        // Check if we need a texture for pattern fill style
        let pattern_image_rid =
            if let FillStyle::Pattern { image_rid, .. } = &render_state.fill_style {
                Some(*image_rid)
            } else {
                None
            };

        // Apply transformation to all four corners of the rectangle
        let top_left = transform_point(&rect.start, &render_state.transform);
        let bottom_right = transform_point(&rect.end, &render_state.transform);
        let top_right = transform_point(
            &Point {
                x: rect.end.x,
                y: rect.start.y,
            },
            &render_state.transform,
        );
        let bottom_left = transform_point(
            &Point {
                x: rect.start.x,
                y: rect.end.y,
            },
            &render_state.transform,
        );

        let tl = translate_coords(&top_left, &self.dimensions);
        let tr = translate_coords(&top_right, &self.dimensions);
        let bl = translate_coords(&bottom_left, &self.dimensions);
        let br = translate_coords(&bottom_right, &self.dimensions);

        let rect_triangles =
            |tl: (f32, f32), bl: (f32, f32), tr: (f32, f32), br: (f32, f32)| -> Vec<(f32, f32)> {
                vec![tl, bl, tr, bl, br, tr]
            };

        // Render shadow first if enabled
        if is_shadow_enabled(render_state) {
            let shadow_fill_data = create_shadow_fill_data(render_state, &fill_data);
            let offset_x =
                (render_state.shadow_offset_x / self.dimensions.width as f64) as f32 * 2.0;
            let offset_y =
                -(render_state.shadow_offset_y / self.dimensions.height as f64) as f32 * 2.0;

            let shadow_vertex = rect_triangles(
                (tl.0 + offset_x, tl.1 + offset_y),
                (bl.0 + offset_x, bl.1 + offset_y),
                (tr.0 + offset_x, tr.1 + offset_y),
                (br.0 + offset_x, br.1 + offset_y),
            );

            self.create_render_command_with_texture(
                RenderData {
                    length: shadow_vertex.len() as u32,
                    vertex: shadow_vertex,
                    fill_data: shadow_fill_data,
                },
                None,
            );
        }

        let vertex = rect_triangles(tl, bl, tr, br);
        let texture_view = pattern_image_rid
            .and_then(|image_rid| self.texture_cache.get(&image_rid))
            .map(|t| t.create_view(&Default::default()));

        self.create_render_command_with_texture_view(
            RenderData {
                length: vertex.len() as u32,
                vertex,
                fill_data,
            },
            texture_view,
        );
    }

    /// Fill a polygon given its perimeter.
    pub fn render_polygon(&mut self, polygon: Path, render_state: &RenderState) {
        if polygon.len() < 3 {
            return;
        }
        let triangles = if is_convex_polygon(&polygon) {
            let mut out: Path = Vec::with_capacity(3 * (polygon.len() - 2));
            for i in 1..(polygon.len() - 1) {
                out.push(polygon[0].clone());
                out.push(polygon[i].clone());
                out.push(polygon[i + 1].clone());
            }
            out
        } else {
            earcut_triangulate(&polygon)
        };
        self.render_triangles(triangles, render_state);
    }

    /// Dispatch a pre-triangulated list of world-space triangles to the GPU.
    pub fn render_triangles(&mut self, triangles: Path, render_state: &RenderState) {
        debug_assert!(
            triangles.len().is_multiple_of(3),
            "render_triangles: length must be a multiple of 3"
        );
        if triangles.is_empty() {
            return;
        }

        let fill_data = self.create_fill_data(render_state);

        let pattern_image_rid =
            if let FillStyle::Pattern { image_rid, .. } = &render_state.fill_style {
                Some(*image_rid)
            } else {
                None
            };

        // Project once.
        let projected: Vec<Coordinate> = triangles
            .iter()
            .map(|p| {
                let transformed = transform_point(p, &render_state.transform);
                translate_coords(&transformed, &self.dimensions)
            })
            .collect();

        // Shadow pass.
        if is_shadow_enabled(render_state) {
            let shadow_fill_data = create_shadow_fill_data(render_state, &fill_data);
            let offset_x =
                (render_state.shadow_offset_x / self.dimensions.width as f64) as f32 * 2.0;
            let offset_y =
                -(render_state.shadow_offset_y / self.dimensions.height as f64) as f32 * 2.0;

            let shadow_vertex: Vec<Coordinate> = projected
                .iter()
                .map(|&(x, y)| (x + offset_x, y + offset_y))
                .collect();

            self.create_render_command_with_texture(
                RenderData {
                    length: shadow_vertex.len() as u32,
                    vertex: shadow_vertex,
                    fill_data: shadow_fill_data,
                },
                None,
            );
        }

        let texture_view = pattern_image_rid
            .and_then(|image_rid| self.texture_cache.get(&image_rid))
            .map(|t| t.create_view(&Default::default()));

        self.create_render_command_with_texture_view(
            RenderData {
                length: projected.len() as u32,
                vertex: projected,
                fill_data,
            },
            texture_view,
        );
    }

    /// Renders a quadratic Bezier curve from start point through control point to end point
    pub fn render_quadratic_bezier(
        &mut self,
        start: Point,
        control: Point,
        end: Point,
        render_state: &RenderState,
        segments: usize,
        line_width: f64,
    ) {
        // Tessellate the curve into line segments
        let points = self.tessellate_quadratic_bezier(start, control, end, segments);

        // Render the line segments as a connected path
        self.render_polyline(points, render_state, line_width);
    }

    /// Renders a cubic Bezier curve from start through two control points to end point
    #[allow(clippy::too_many_arguments)]
    pub fn render_cubic_bezier(
        &mut self,
        start: Point,
        control1: Point,
        control2: Point,
        end: Point,
        render_state: &RenderState,
        segments: usize,
        line_width: f64,
    ) {
        // Tessellate the curve into line segments
        let points = self.tessellate_cubic_bezier(start, control1, control2, end, segments);

        // Render the line segments as a connected path
        self.render_polyline(points, render_state, line_width);
    }

    /// Renders a connected series of line segments with a specified width
    pub fn render_polyline(
        &mut self,
        points: Vec<Point>,
        render_state: &RenderState,
        line_width: f64,
    ) {
        if points.len() < 2 {
            return; // Need at least two points to make a line
        }

        // Create a vector of triangles to form the line with width
        let mut vertices = Vec::new();

        for i in 0..points.len() - 1 {
            let p1 = &points[i];
            let p2 = &points[i + 1];

            // Calculate the direction vector
            let dx = p2.x - p1.x;
            let dy = p2.y - p1.y;

            // Normalize the direction
            let length = (dx * dx + dy * dy).sqrt();
            if length < 0.0001 {
                continue; // Skip zero-length segments
            }

            let nx = dx / length;
            let ny = dy / length;

            // Calculate the perpendicular vector with half line width
            let half_width = line_width / 2.0;
            let px = -ny * half_width;
            let py = nx * half_width;

            // Create four corners of the line segment as a rectangle
            let a = Point {
                x: p1.x + px,
                y: p1.y + py,
            };
            let b = Point {
                x: p1.x - px,
                y: p1.y - py,
            };
            let c = Point {
                x: p2.x + px,
                y: p2.y + py,
            };
            let d = Point {
                x: p2.x - px,
                y: p2.y - py,
            };

            // Add rectangle as two triangles
            vertices.push(a.clone());
            vertices.push(b.clone());
            vertices.push(c.clone());

            vertices.push(b.clone());
            vertices.push(d.clone());
            vertices.push(c.clone());
        }

        // Fan triangulation would connect unrelated stroke segments and distort the shape.
        self.render_triangles(vertices, render_state);
    }

    #[allow(dead_code)]
    /// Render an arc as a filled polygon (fan) using tessellation
    pub fn render_arc(
        &mut self,
        center_x: f64,
        center_y: f64,
        radius: f64,
        start_angle: f64,
        end_angle: f64,
        render_state: &RenderState,
    ) {
        // Tessellate arc into points
        const SEGMENTS: usize = 32;
        let angle_diff = end_angle - start_angle;
        let step = angle_diff / SEGMENTS as f64;
        let mut points = Vec::new();
        // Center point for fan
        points.push(crate::renderer::Point {
            x: center_x,
            y: center_y,
        });
        for i in 0..=SEGMENTS {
            let angle = start_angle + (i as f64 * step);
            let x = center_x + radius * angle.cos();
            let y = center_y + radius * angle.sin();
            points.push(crate::renderer::Point { x, y });
        }
        // Render as polygon (triangle fan)
        self.render_polygon(points, render_state);
    }

    /// Tessellate a quadratic Bezier curve into line segments
    fn tessellate_quadratic_bezier(
        &self,
        start: Point,
        control: Point,
        end: Point,
        segments: usize,
    ) -> Vec<Point> {
        let mut points = Vec::with_capacity(segments + 1);

        for i in 0..=segments {
            let t = i as f64 / segments as f64;
            let t_inv = 1.0 - t;

            let x = t_inv * t_inv * start.x + 2.0 * t_inv * t * control.x + t * t * end.x;
            let y = t_inv * t_inv * start.y + 2.0 * t_inv * t * control.y + t * t * end.y;

            points.push(Point { x, y });
        }

        points
    }

    /// Tessellate a cubic Bezier curve into line segments
    fn tessellate_cubic_bezier(
        &self,
        start: Point,
        control1: Point,
        control2: Point,
        end: Point,
        segments: usize,
    ) -> Vec<Point> {
        let mut points = Vec::with_capacity(segments + 1);

        for i in 0..=segments {
            let t = i as f64 / segments as f64;
            let t_inv = 1.0 - t;

            let t_inv_sq = t_inv * t_inv;
            let t_sq = t * t;

            let x = t_inv_sq * t_inv * start.x
                + 3.0 * t_inv_sq * t * control1.x
                + 3.0 * t_inv * t_sq * control2.x
                + t_sq * t * end.x;

            let y = t_inv_sq * t_inv * start.y
                + 3.0 * t_inv_sq * t * control1.y
                + 3.0 * t_inv * t_sq * control2.y
                + t_sq * t * end.y;

            points.push(Point { x, y });
        }

        points
    }

    /// Renders an ellipse as a filled polygon using tessellation
    #[allow(clippy::too_many_arguments)]
    pub fn render_ellipse(
        &mut self,
        center_x: f64,
        center_y: f64,
        radius_x: f64,
        radius_y: f64,
        rotation: f64,
        start_angle: f64,
        end_angle: f64,
        render_state: &RenderState,
    ) {
        // Tessellate ellipse into points
        const SEGMENTS: usize = 64;
        let angle_diff = if end_angle > start_angle {
            end_angle - start_angle
        } else {
            (end_angle + 2.0 * std::f64::consts::PI) - start_angle
        };
        let step = angle_diff / SEGMENTS as f64;
        let mut points = Vec::new();

        for i in 0..=SEGMENTS {
            let angle = start_angle + (i as f64 * step);
            // Apply ellipse parameters
            let x = radius_x * angle.cos();
            let y = radius_y * angle.sin();

            // Apply rotation if needed
            let (rotated_x, rotated_y) = if rotation != 0.0 {
                let cos_rot = rotation.cos();
                let sin_rot = rotation.sin();
                (x * cos_rot - y * sin_rot, x * sin_rot + y * cos_rot)
            } else {
                (x, y)
            };

            points.push(crate::renderer::Point {
                x: center_x + rotated_x,
                y: center_y + rotated_y,
            });
        }

        // Render as polygon
        self.render_polygon(points, render_state);
    }

    /// Renders a rounded rectangle as a filled polygon using tessellation
    pub fn render_rounded_rect(
        &mut self,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        radius: f64,
        render_state: &RenderState,
    ) {
        // Clamp radius to valid range
        let max_radius = (width.min(height)) / 2.0;
        let radius = radius.min(max_radius).max(0.0);

        if radius <= 0.0 {
            // Just render as regular rectangle
            let rect = Rect {
                start: Point { x, y },
                end: Point {
                    x: x + width,
                    y: y + height,
                },
            };
            self.render_rect(rect, render_state);
            return;
        }

        let mut points = Vec::new();
        const CORNER_SEGMENTS: usize = 8;
        let step = std::f64::consts::PI / (2.0 * CORNER_SEGMENTS as f64);

        // Top-left corner
        for i in 0..=CORNER_SEGMENTS {
            let angle = std::f64::consts::PI + (i as f64 * step);
            let corner_x = x + radius + radius * angle.cos();
            let corner_y = y + radius + radius * angle.sin();
            points.push(Point {
                x: corner_x,
                y: corner_y,
            });
        }

        // Top-right corner
        for i in 0..=CORNER_SEGMENTS {
            let angle = 1.5 * std::f64::consts::PI + (i as f64 * step);
            let corner_x = x + width - radius + radius * angle.cos();
            let corner_y = y + radius + radius * angle.sin();
            points.push(Point {
                x: corner_x,
                y: corner_y,
            });
        }

        // Bottom-right corner
        for i in 0..=CORNER_SEGMENTS {
            let angle = 0.0 + (i as f64 * step);
            let corner_x = x + width - radius + radius * angle.cos();
            let corner_y = y + height - radius + radius * angle.sin();
            points.push(Point {
                x: corner_x,
                y: corner_y,
            });
        }

        // Bottom-left corner
        for i in 0..=CORNER_SEGMENTS {
            let angle = 0.5 * std::f64::consts::PI + (i as f64 * step);
            let corner_x = x + radius + radius * angle.cos();
            let corner_y = y + height - radius + radius * angle.sin();
            points.push(Point {
                x: corner_x,
                y: corner_y,
            });
        }

        // Render as polygon
        self.render_polygon(points, render_state);
    }

    /// Load image data into a GPU texture and cache it
    pub fn load_image_texture(
        &mut self,
        image_rid: u32,
        image_data: &[u8],
        width: u32,
        height: u32,
    ) {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some(&format!("Image Texture {}", image_rid)),
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            mip_level_count: 1,
            sample_count: 1,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height,
                width,
            },
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });

        // Upload image data to texture
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            image_data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4 * width),
                rows_per_image: Some(height),
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );

        self.texture_cache.insert(image_rid, texture);
    }

    /// Render an image onto the canvas
    #[allow(clippy::too_many_arguments)]
    pub fn render_image(
        &mut self,
        image_rid: u32,
        sx: f64,
        sy: f64,
        s_width: f64,
        s_height: f64,
        dx: f64,
        dy: f64,
        d_width: f64,
        d_height: f64,
        render_state: &RenderState,
    ) {
        // Check if texture exists in cache
        if !self.texture_cache.contains_key(&image_rid) {
            return;
        }

        // Get texture data and create view before any mutable borrows
        let (u_start, v_start, u_end, v_end, texture_view) = {
            let texture = self.texture_cache.get(&image_rid).unwrap();
            let texture_size = texture.size();
            let u_start = (sx / texture_size.width as f64) as f32;
            let v_start = (sy / texture_size.height as f64) as f32;
            let u_end = ((sx + s_width) / texture_size.width as f64) as f32;
            let v_end = ((sy + s_height) / texture_size.height as f64) as f32;

            let view = texture.create_view(&Default::default());
            (u_start, v_start, u_end, v_end, view)
        };

        // Transform destination rectangle corners
        let top_left = transform_point(&Point { x: dx, y: dy }, &render_state.transform);
        let top_right = transform_point(
            &Point {
                x: dx + d_width,
                y: dy,
            },
            &render_state.transform,
        );
        let bottom_right = transform_point(
            &Point {
                x: dx + d_width,
                y: dy + d_height,
            },
            &render_state.transform,
        );
        let bottom_left = transform_point(
            &Point {
                x: dx,
                y: dy + d_height,
            },
            &render_state.transform,
        );

        // Convert to clip space
        let tl = translate_coords(&top_left, &self.dimensions);
        let tr = translate_coords(&top_right, &self.dimensions);
        let br = translate_coords(&bottom_right, &self.dimensions);
        let bl = translate_coords(&bottom_left, &self.dimensions);

        let (tl_v, bl_v, tr_v, br_v) = if self.flip_v_next {
            (v_end, v_start, v_end, v_start)
        } else {
            (v_start, v_end, v_start, v_end)
        };
        self.flip_v_next = false;
        let tl_uv = (u_start, tl_v);
        let bl_uv = (u_start, bl_v);
        let tr_uv = (u_end, tr_v);
        let br_uv = (u_end, br_v);

        let vertex_positions = [tl, bl, tr, bl, br, tr];
        let uvs = [tl_uv, bl_uv, tr_uv, bl_uv, br_uv, tr_uv];

        let mut vertex_data_with_uv = Vec::new();
        for (i, pos) in vertex_positions.iter().enumerate() {
            vertex_data_with_uv.extend_from_slice(&pos.0.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&pos.1.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&uvs[i].0.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&uvs[i].1.to_ne_bytes());
        }

        // Create render command with texture enabled
        let fill_data = FillData {
            uniforms: create_image_uniforms(render_state),
            gradient: vec![],
        };

        self.create_image_render_command(
            &vertex_data_with_uv,
            fill_data,
            vertex_positions.len() as u32,
            texture_view,
        );
    }

    /// Upload a rasterized text bitmap into the bounded GPU text cache and return its metadata.
    pub fn insert_text_texture(
        &mut self,
        key: crate::text::TextCacheKey,
        rendered: &crate::text::RenderedText,
    ) {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Cached Text Texture"),
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            mip_level_count: 1,
            sample_count: 1,
            size: wgpu::Extent3d {
                depth_or_array_layers: 1,
                height: rendered.height,
                width: rendered.width,
            },
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &rendered.bitmap,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4 * rendered.width),
                rows_per_image: Some(rendered.height),
            },
            wgpu::Extent3d {
                width: rendered.width,
                height: rendered.height,
                depth_or_array_layers: 1,
            },
        );
        let view = texture.create_view(&Default::default());
        self.text_texture_cache.put(
            key,
            CachedTextGpu {
                texture,
                view,
                width: rendered.width,
                height: rendered.height,
                baseline_y: rendered.baseline_y,
                x_offset: rendered.x_offset,
                ascent: rendered.ascent,
                descent: rendered.descent,
                advance_width: rendered.advance_width,
            },
        );
    }

    /// Draw a cached GPU text texture at the given destination rectangle.
    pub fn render_cached_text(
        &mut self,
        key: &crate::text::TextCacheKey,
        dx: f64,
        dy: f64,
        d_width: f64,
        d_height: f64,
        render_state: &RenderState,
    ) {
        let Some(cached) = self.text_texture_cache.get(key) else {
            return;
        };
        let texture_view = cached.view.clone();
        self.render_quad_with_view(
            0.0,
            0.0,
            1.0,
            1.0,
            dx,
            dy,
            d_width,
            d_height,
            render_state,
            texture_view,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn render_quad_with_view(
        &mut self,
        u_start: f32,
        v_start: f32,
        u_end: f32,
        v_end: f32,
        dx: f64,
        dy: f64,
        d_width: f64,
        d_height: f64,
        render_state: &RenderState,
        texture_view: wgpu::TextureView,
    ) {
        let top_left = transform_point(&Point { x: dx, y: dy }, &render_state.transform);
        let top_right = transform_point(
            &Point {
                x: dx + d_width,
                y: dy,
            },
            &render_state.transform,
        );
        let bottom_right = transform_point(
            &Point {
                x: dx + d_width,
                y: dy + d_height,
            },
            &render_state.transform,
        );
        let bottom_left = transform_point(
            &Point {
                x: dx,
                y: dy + d_height,
            },
            &render_state.transform,
        );

        let tl = translate_coords(&top_left, &self.dimensions);
        let tr = translate_coords(&top_right, &self.dimensions);
        let br = translate_coords(&bottom_right, &self.dimensions);
        let bl = translate_coords(&bottom_left, &self.dimensions);

        let (tl_v, bl_v, tr_v, br_v) = if self.flip_v_next {
            (v_end, v_start, v_end, v_start)
        } else {
            (v_start, v_end, v_start, v_end)
        };
        self.flip_v_next = false;
        let tl_uv = (u_start, tl_v);
        let bl_uv = (u_start, bl_v);
        let tr_uv = (u_end, tr_v);
        let br_uv = (u_end, br_v);

        let vertex_positions = [tl, bl, tr, bl, br, tr];
        let uvs = [tl_uv, bl_uv, tr_uv, bl_uv, br_uv, tr_uv];

        let mut vertex_data_with_uv = Vec::with_capacity(6 * 16);
        for (i, pos) in vertex_positions.iter().enumerate() {
            vertex_data_with_uv.extend_from_slice(&pos.0.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&pos.1.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&uvs[i].0.to_ne_bytes());
            vertex_data_with_uv.extend_from_slice(&uvs[i].1.to_ne_bytes());
        }

        let fill_data = FillData {
            uniforms: create_image_uniforms(render_state),
            gradient: vec![],
        };

        self.create_image_render_command(
            &vertex_data_with_uv,
            fill_data,
            vertex_positions.len() as u32,
            texture_view,
        );
    }

    /// Create a render command specifically for images with UV coordinates
    fn create_image_render_command(
        &mut self,
        vertex_data: &[u8],
        fill_data: FillData,
        length: u32,
        texture_view: wgpu::TextureView,
    ) {
        let first_vertex = (self.frame_vertex_data.len() / 16) as u32;
        self.frame_vertex_data.extend_from_slice(vertex_data);

        let uniform_bytes = fill_data.uniforms.encode_gpu();
        let _ = self.next_uniform_buffer();
        let uniform_idx = self.uniform_cursor - 1;
        self.queue
            .write_buffer(&self.uniform_pool[uniform_idx], 0, &uniform_bytes);

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.uniform_pool[uniform_idx],
                        offset: 0,
                        size: None,
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: &self.default_gradient_buffer,
                        offset: 0,
                        size: None,
                    }),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.default_sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(&texture_view),
                },
            ],
        });

        self.commands.push(RenderCommand {
            first_vertex,
            bind_group,
            length,
            is_clear: false,
        });
    }

    /// Set the clipping path for the renderer
    pub fn set_clip_path(&mut self, path: Option<Path>) {
        self.clip_path = path;
    }

    /// Render the clipping path to the stencil buffer
    fn render_clip_to_stencil(&self, encoder: &mut wgpu::CommandEncoder, clip_path: &Path) {
        // Create a simple pipeline for writing to stencil buffer
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Stencil Shader"),
                source: wgpu::ShaderSource::Wgsl(std::borrow::Cow::from(
                    r#"
                @vertex
                fn vs_main(@location(0) position: vec2f) -> @builtin(position) vec4f {
                    return vec4f(position, 0.0, 1.0);
                }

                @fragment
                fn fs_main() -> @location(0) vec4f {
                    return vec4f(0.0, 0.0, 0.0, 0.0);
                }
                "#,
                )),
            });

        let pipeline_layout = self
            .device
            .create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Stencil Pipeline Layout"),
                bind_group_layouts: &[],
                immediate_size: 0,
            });

        let stencil_pipeline =
            self.device
                .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("Stencil Pipeline"),
                    layout: Some(&pipeline_layout),
                    cache: None,
                    vertex: wgpu::VertexState {
                        module: &module,
                        entry_point: Some("vs_main"),
                        compilation_options: Default::default(),
                        buffers: &[Some(wgpu::VertexBufferLayout {
                            array_stride: 8, // 2 floats (x, y)
                            step_mode: wgpu::VertexStepMode::Vertex,
                            attributes: &[wgpu::VertexAttribute {
                                format: wgpu::VertexFormat::Float32x2,
                                offset: 0,
                                shader_location: 0,
                            }],
                        })],
                    },
                    fragment: Some(wgpu::FragmentState {
                        module: &module,
                        entry_point: Some("fs_main"),
                        compilation_options: Default::default(),
                        targets: &[Some(wgpu::ColorTargetState {
                            format: self.background.format(),
                            blend: None,
                            write_mask: wgpu::ColorWrites::empty(), // Don't write to color buffer
                        })],
                    }),
                    primitive: wgpu::PrimitiveState {
                        topology: wgpu::PrimitiveTopology::TriangleList,
                        strip_index_format: None,
                        front_face: wgpu::FrontFace::Ccw,
                        cull_mode: None,
                        polygon_mode: wgpu::PolygonMode::Fill,
                        unclipped_depth: false,
                        conservative: false,
                    },
                    depth_stencil: Some(wgpu::DepthStencilState {
                        format: wgpu::TextureFormat::Depth24PlusStencil8,
                        depth_write_enabled: Some(false),
                        depth_compare: Some(wgpu::CompareFunction::Always),
                        stencil: wgpu::StencilState {
                            front: wgpu::StencilFaceState {
                                compare: wgpu::CompareFunction::Always,
                                fail_op: wgpu::StencilOperation::Keep,
                                depth_fail_op: wgpu::StencilOperation::Keep,
                                pass_op: wgpu::StencilOperation::Replace,
                            },
                            back: wgpu::StencilFaceState {
                                compare: wgpu::CompareFunction::Always,
                                fail_op: wgpu::StencilOperation::Keep,
                                depth_fail_op: wgpu::StencilOperation::Keep,
                                pass_op: wgpu::StencilOperation::Replace,
                            },
                            read_mask: 0xff,
                            write_mask: 0xff,
                        },
                        bias: wgpu::DepthBiasState::default(),
                    }),
                    multisample: wgpu::MultisampleState {
                        count: MSAA_SAMPLES,
                        mask: !0,
                        alpha_to_coverage_enabled: false,
                    },
                    multiview_mask: None,
                });

        // Convert path to triangles using a simple fan triangulation
        let mut vertices = Vec::new();
        if clip_path.len() >= 3 {
            for i in 1..clip_path.len() - 1 {
                let p0 = translate_coords(&clip_path[0], &self.dimensions);
                let p1 = translate_coords(&clip_path[i], &self.dimensions);
                let p2 = translate_coords(&clip_path[i + 1], &self.dimensions);

                vertices.extend_from_slice(&p0.0.to_ne_bytes());
                vertices.extend_from_slice(&p0.1.to_ne_bytes());
                vertices.extend_from_slice(&p1.0.to_ne_bytes());
                vertices.extend_from_slice(&p1.1.to_ne_bytes());
                vertices.extend_from_slice(&p2.0.to_ne_bytes());
                vertices.extend_from_slice(&p2.1.to_ne_bytes());
            }
        }

        let vertex_buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Clip Path Vertices"),
            mapped_at_creation: false,
            size: vertices.len() as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::VERTEX,
        });
        self.queue.write_buffer(&vertex_buffer, 0, &vertices);

        // Render to stencil buffer
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Stencil Pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &self.background.create_view(&Default::default()),
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: wgpu::StoreOp::Store,
                },
                resolve_target: None,
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &self.stencil_texture.create_view(&Default::default()),
                depth_ops: None,
                stencil_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(0),
                    store: wgpu::StoreOp::Store,
                }),
            }),
            occlusion_query_set: None,
            timestamp_writes: None,
            multiview_mask: None,
        });

        pass.set_pipeline(&stencil_pipeline);
        pass.set_stencil_reference(1);
        pass.set_vertex_buffer(0, vertex_buffer.slice(..));
        pass.draw(0..(vertices.len() / 8) as u32, 0..1);
    }
}

/// Helper function to check if shadow is enabled
fn is_shadow_enabled(render_state: &RenderState) -> bool {
    render_state.shadow_blur > 0.0
        || render_state.shadow_offset_x != 0.0
        || render_state.shadow_offset_y != 0.0
}

/// Helper function to extract shadow color as Color array
fn get_shadow_color(render_state: &RenderState) -> [f32; 4] {
    match &render_state.shadow_color {
        FillStyle::Color { r, g, b, a } => [*r, *g, *b, *a],
        _ => [0.0, 0.0, 0.0, 0.0], // Default to transparent black
    }
}

/// Helper function to convert LineCap to u32
fn line_cap_to_u32(line_cap: &LineCap) -> u32 {
    match line_cap {
        LineCap::Butt => 0,
        LineCap::Round => 1,
        LineCap::Square => 2,
    }
}

/// Helper function to convert LineJoin to u32
fn line_join_to_u32(line_join: &LineJoin) -> u32 {
    match line_join {
        LineJoin::Bevel => 0,
        LineJoin::Round => 1,
        LineJoin::Miter => 2,
    }
}

/// Helper function to create shadow fill data by modifying the main fill data
fn create_shadow_fill_data(render_state: &RenderState, main_fill_data: &FillData) -> FillData {
    let shadow_color = get_shadow_color(render_state);
    let mut shadow_uniforms = main_fill_data.uniforms.clone();

    // Override with shadow-specific properties
    shadow_uniforms.color = shadow_color;
    shadow_uniforms.stroke_color = shadow_color;
    shadow_uniforms.fill_style = 0; // Force solid color fill for shadows
    shadow_uniforms.is_stroke = 0; // Shadows are always fills, never strokes

    // For simple shadows (no blur), we render at the shadow offset position
    // This is handled by translating the geometry, not the transform

    FillData {
        uniforms: shadow_uniforms,
        gradient: vec![], // Shadows don't use gradients, just solid color
    }
}

/// Helper function to create uniforms for image rendering
fn create_image_uniforms(render_state: &RenderState) -> Uniforms {
    Uniforms {
        color: [1.0, 1.0, 1.0, 1.0],
        gradient_start: (0.0, 0.0),
        gradient_end: (0.0, 0.0),
        fill_style: 0,
        global_alpha: render_state.global_alpha,
        radius_start: 0.0,
        radius_end: 0.0,
        stroke_color: [0.0, 0.0, 0.0, 0.0],
        stroke_width: 0.0,
        is_stroke: 0,
        transform: transform_to_mat3(&render_state.transform),
        has_texture: 1,
        composite_operation: render_state.composite_operation as u32,
        shadow_blur: render_state.shadow_blur as f32,
        shadow_color: get_shadow_color(render_state),
        shadow_offset: (
            render_state.shadow_offset_x as f32,
            render_state.shadow_offset_y as f32,
        ),
        line_cap: line_cap_to_u32(&render_state.line_cap),
        line_join: line_join_to_u32(&render_state.line_join),
        miter_limit: render_state.miter_limit as f32,
        pattern_repetition: 0, // Not used for images
    }
}

pub fn translate_coords(point: &Point, dimensions: &Dimensions) -> (f32, f32) {
    let x = (point.x / (dimensions.width as f64) * 2.0 - 1.0) as f32;
    let y = (point.y / (dimensions.height as f64) * -2.0 + 1.0) as f32;
    (x, y)
}

/// Signed area × 2 of a polygon (positive = CCW, negative = CW).
fn polygon_signed_area2(poly: &[Point]) -> f64 {
    let n = poly.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = &poly[i];
        let b = &poly[(i + 1) % n];
        sum += a.x * b.y - b.x * a.y;
    }
    sum
}

/// True if every interior vertex of `poly` turns in the same direction.
fn is_convex_polygon(poly: &[Point]) -> bool {
    let n = poly.len();
    if n < 4 {
        return true;
    }
    let mut sign = 0i8;
    for i in 0..n {
        let a = &poly[i];
        let b = &poly[(i + 1) % n];
        let c = &poly[(i + 2) % n];
        let cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        if cross.abs() < 1e-9 {
            continue;
        }
        let s: i8 = if cross > 0.0 { 1 } else { -1 };
        if sign == 0 {
            sign = s;
        } else if sign != s {
            return false;
        }
    }
    true
}

/// Ear-clipping triangulation for a simple polygon (handles concave but not
/// self-intersecting). Normalizes winding to CCW, then repeatedly clips the
/// "pointiest" convex ear whose triangle contains no other vertex.
fn earcut_triangulate(poly: &[Point]) -> Path {
    let n = poly.len();
    if n < 3 {
        return Vec::new();
    }
    // Work in CCW so the convex-vertex test is consistent.
    let ccw = polygon_signed_area2(poly) >= 0.0;
    let mut idx: Vec<usize> = if ccw {
        (0..n).collect()
    } else {
        (0..n).rev().collect()
    };

    let cross = |a: &Point, b: &Point, c: &Point| -> f64 {
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    };
    let point_in_tri = |p: &Point, a: &Point, b: &Point, c: &Point| -> bool {
        let d1 = cross(a, b, p);
        let d2 = cross(b, c, p);
        let d3 = cross(c, a, p);
        let has_neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
        let has_pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
        !(has_neg && has_pos)
    };

    let mut out: Path = Vec::with_capacity(3 * (n - 2));
    // Bail-out counter avoids an infinite loop on degenerate/self-intersecting
    // input (ear finder may fail to find a valid ear).
    let mut guard = 2 * idx.len();
    while idx.len() > 3 && guard > 0 {
        guard -= 1;
        let m = idx.len();
        let mut clipped = false;
        for i in 0..m {
            let ia = idx[(i + m - 1) % m];
            let ib = idx[i];
            let ic = idx[(i + 1) % m];
            let a = &poly[ia];
            let b = &poly[ib];
            let c = &poly[ic];
            // Reflex vertex -> not an ear.
            if cross(a, b, c) <= 0.0 {
                continue;
            }
            // Some other vertex inside the candidate ear -> not an ear.
            let mut contains_other = false;
            for (j, &jidx) in idx.iter().enumerate() {
                if j == i || j == (i + m - 1) % m || j == (i + 1) % m {
                    continue;
                }
                if point_in_tri(&poly[jidx], a, b, c) {
                    contains_other = true;
                    break;
                }
            }
            if contains_other {
                continue;
            }
            out.push(a.clone());
            out.push(b.clone());
            out.push(c.clone());
            idx.remove(i);
            clipped = true;
            break;
        }
        if !clipped {
            // Keep degenerate polygons visible when ear clipping cannot finish.
            break;
        }
    }
    if idx.len() == 3 {
        out.push(poly[idx[0]].clone());
        out.push(poly[idx[1]].clone());
        out.push(poly[idx[2]].clone());
    } else if idx.len() > 3 {
        // Fan fallback from the ear-clip bailout path.
        for i in 1..(idx.len() - 1) {
            out.push(poly[idx[0]].clone());
            out.push(poly[idx[i]].clone());
            out.push(poly[idx[i + 1]].clone());
        }
    }
    out
}
