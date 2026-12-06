// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `internal_canvas_create` function creates a canvas with the specified width and height.
   */
  export function internal_canvas_create(
    width: number,
    height: number,
  ): number;

  /**
   * The `internal_canvas_get_width` function gets the width of the canvas.
   */
  export function internal_canvas_get_width(rid: number): number;

  /**
   * The `internal_canvas_get_height` function gets the height of the canvas.
   */
  export function internal_canvas_get_height(rid: number): number;
  /**
   * The `internal_canvas_arc` function creates an arc on the canvas.
   */
  export function internal_canvas_arc(
    rid: number,
    x: number,
    y: number,
    radius: number,
    start_angle: number,
    end_angle: number,
  ): void;

  /**
   * The `internal_canvas_arc_to` function creates an arc on the canvas.
   */
  export function internal_canvas_arc_to(
    rid: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number,
  ): void;

  /**
   * The `internal_canvas_begin_path` function begins a new path on the canvas.
   */
  export function internal_canvas_begin_path(rid: number): void;

  /**
   * The `internal_canvas_bezier_curve_to` function creates a bezier curve on the canvas.
   */
  export function internal_canvas_bezier_curve_to(
    rid: number,
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  /**
   * Clears the specified rectangle on the canvas.
   */
  export function internal_canvas_clear_rect(
    rid: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;

  /**
   * The `internal_canvas_close_path` function closes the current path on the canvas.
   */
  export function internal_canvas_close_path(rid: number): void;
  /**
   * Draws a filled rectangle on the specified canvas.
   */
  export function internal_canvas_fill_rect(
    rid: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  /**
   * Draws a stroke rectangle on the specified canvas.
   */
  export function internal_canvas_stroke_rect(
    rid: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;

  /**
   * The `internal_canvas_render` function renders the canvas to finalize GPU operations.
   * Returns true if rendering was successful, false otherwise.
   */
  export function internal_canvas_render(rid: number): boolean;

  /**
   * The `internal_canvas_save_as_png` function saves the canvas as a PNG file.
   * Returns true if save was successful, false otherwise.
   */
  export function internal_canvas_save_as_png(
    rid: number,
    path: string,
  ): boolean;

  /**
   * The `internal_canvas_get_fill_style` function gets the current fill style of the canvas context.
   * Returns the fill style as a CSS color string.
   */
  export function internal_canvas_get_fill_style(rid: number): string | number;

  /**
   * The `internal_canvas_set_fill_style` function sets the fill style of the canvas context.
   * Accepts CSS color strings like '#ff0000', 'rgb(255, 0, 0)', 'rgba(255, 0, 0, 0.5)', 'red', etc.
   */
  export function internal_canvas_set_fill_style(
    rid: number,
    style: string | number,
  ): void;

  /**
   * The `internal_canvas_move_to` function moves the path starting point to the specified coordinates.
   */
  export function internal_canvas_move_to(
    rid: number,
    x: number,
    y: number,
  ): void;

  /**
   * The `internal_canvas_line_to` function connects the last point in the current sub-path to the specified coordinates with a straight line.
   */
  export function internal_canvas_line_to(
    rid: number,
    x: number,
    y: number,
  ): void;

  /**
   * The `internal_canvas_fill` function fills the current path with the current fill style.
   */
  export function internal_canvas_fill(rid: number): void;

  /**
   * The `internal_canvas_stroke` function strokes the current path with the current stroke style.
   */
  export function internal_canvas_stroke(rid: number): void;

  /**
   * The `internal_canvas_rect` function adds a rectangle to the current path.
   */
  export function internal_canvas_rect(
    rid: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;

  /**
   * The `internal_canvas_set_line_width` function sets the line width for stroking on the canvas.
   */
  export function internal_canvas_set_line_width(
    rid: number,
    lineWidth: number,
  ): void;

  /**
   * The `internal_canvas_set_stroke_style` function sets the stroke style of the canvas context.
   * Accepts CSS color strings like '#ff0000', 'rgb(255, 0, 0)', 'rgba(255, 0, 0, 0.5)', 'red', etc.
   */
  export function internal_canvas_set_stroke_style(
    rid: number,
    style: string,
  ): void;

  /**
   * The `internal_canvas_set_line_dash` function sets the line dash pattern and optional offset
   * for the specified canvas resource. The `pattern` argument may be an array-like value or
   * a string; the runtime will accept either and coerce/parse it as needed.
   */
  export function internal_canvas_set_line_dash(
    rid: number,
    pattern: unknown,
    offset?: number,
  ): void;

  /**
   * Serialized dash state for the canvas wrapper.
   */
  export function internal_canvas_get_line_dash(rid: number): string;

  /**
   * The `internal_canvas_get_global_alpha` function gets the global alpha value of the canvas context.
   * Returns the global alpha as a number (floating point between 0.0 and 1.0).
   */
  export function internal_canvas_get_global_alpha(rid: number): number;

  /**
   * The `internal_canvas_set_global_alpha` function sets the global alpha value of the canvas context.
   * Accepts a global alpha value as an integer (scaled by 1000).
   */
  export function internal_canvas_set_global_alpha(
    rid: number,
    alpha: number,
  ): void;

  /**
   * The `internal_canvas_get_global_composite_operation` function gets the current global composite operation of the canvas context.
   * Returns the composite operation as a string (e.g., "source-over", "multiply", "screen", etc.).
   */
  export function internal_canvas_get_global_composite_operation(
    rid: number,
  ): string;

  export function internal_canvas_get_shadow_blur(rid: number): number;

  /**
   * The `internal_canvas_set_shadow_blur` function sets the shadow blur amount for the canvas context.
   */
  export function internal_canvas_set_shadow_blur(
    rid: number,
    blur: number,
  ): void;

  /**
   * The `internal_canvas_get_shadow_color` function gets the shadow color of the canvas context.
   * Returns the shadow color as a CSS color string.
   */
  export function internal_canvas_get_shadow_color(rid: number): string;

  /**
   * The `internal_canvas_set_shadow_color` function sets the shadow color for the canvas context.
   * Accepts CSS color strings like '#000000', 'rgba(0, 0, 0, 0.5)', 'black', etc.
   */
  export function internal_canvas_set_shadow_color(
    rid: number,
    color: string,
  ): void;

  /**
   * The `internal_canvas_get_shadow_offset_x` function gets the shadow offset in the X direction.
   */
  export function internal_canvas_get_shadow_offset_x(rid: number): number;

  /**
   * The `internal_canvas_set_shadow_offset_x` function sets the shadow offset in the X direction.
   */
  export function internal_canvas_set_shadow_offset_x(
    rid: number,
    offsetX: number,
  ): void;

  /**
   * The `internal_canvas_get_shadow_offset_y` function gets the shadow offset in the Y direction.
   */
  export function internal_canvas_get_shadow_offset_y(rid: number): number;

  /**
   * The `internal_canvas_set_shadow_offset_y` function sets the shadow offset in the Y direction.
   */
  export function internal_canvas_set_shadow_offset_y(
    rid: number,
    offsetY: number,
  ): void;

  /**
   * The `internal_canvas_create_pattern` function creates a pattern from an image with repetition mode.
   * @param imageRid The resource ID of the image to use for the pattern.
   * @param repetition Pattern repetition mode.
   * @returns The resource ID of the created pattern.
   */
  export function internal_canvas_create_pattern(
    imageRid: number,
    repetition: string,
  ): number;

  /**
   * The `internal_canvas_set_global_composite_operation` function sets the global composite operation of the canvas context.
   * Accepts composite operation names like 'source-over', 'multiply', 'screen', 'overlay', etc.
   */
  export function internal_canvas_set_global_composite_operation(
    rid: number,
    operation: string,
  ): void;

  /**
   * The `internal_image_bitmap_create` function creates an ImageBitmap resource and returns its Rid.
   */
  export function internal_image_bitmap_create(path: string): number;
  /**
   * The `internal_image_bitmap_get_width` function returns the width of the ImageBitmap resource.
   */
  export function internal_image_bitmap_get_width(rid: number): number;
  /**
   * The `internal_image_bitmap_get_height` function returns the height of the ImageBitmap resource.
   */
  export function internal_image_bitmap_get_height(rid: number): number;
  /**
   * The `internal_canvas_quadratic_curve_to` function creates a quadratic curve on the canvas.
   */
  export function internal_canvas_quadratic_curve_to(
    rid: number,
    cpx: number,
    cpy: number,
    x: number,
    y: number,
  ): void;

  /**
   * The `internal_canvas_ellipse` function creates an ellipse on the canvas.
   */
  export function internal_canvas_ellipse(
    rid: number,
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;

  /**
   * The `internal_canvas_round_rect` function adds a rounded rectangle to the current path.
   */
  export function internal_canvas_round_rect(
    rid: number,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
  ): void;

  /**
   * The `internal_canvas_save` function saves the current canvas state (styles, transformations, etc.).
   */
  export function internal_canvas_save(rid: number): void;

  /**
   * The `internal_canvas_restore` function restores the most recently saved canvas state.
   */
  export function internal_canvas_restore(rid: number): void;

  /**
   * The `internal_canvas_rotate` function adds a rotation to the transformation matrix.
   */
  export function internal_canvas_rotate(rid: number, angle: number): void;

  /**
   * The `internal_canvas_scale` function adds a scaling transformation to the canvas units.
   */
  export function internal_canvas_scale(
    rid: number,
    x: number,
    y: number,
  ): void;

  /**
   * The `internal_canvas_translate` function adds a translation transformation to the current matrix.
   */
  export function internal_canvas_translate(
    rid: number,
    x: number,
    y: number,
  ): void;

  /**
   * The `internal_canvas_transform` function multiplies the current transformation with the matrix described by the arguments.
   */
  export function internal_canvas_transform(
    rid: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;

  /**
   * The `internal_canvas_set_transform` function resets the current transformation to the identity matrix and then invokes transform().
   */
  export function internal_canvas_set_transform(
    rid: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;

  /**
   * The `internal_canvas_reset_transform` function resets the current transform to the identity matrix.
   */
  export function internal_canvas_reset_transform(rid: number): void;

  /**
   * The `internal_canvas_get_transform` function returns the current transformation matrix as a JSON string.
   */
  export function internal_canvas_get_transform(rid: number): string;

  /**
   * Creates a new empty Path2D object.
   */
  export function internal_path2d_create(): number;

  /**
   * Creates a new Path2D object from another path.
   */
  export function internal_path2d_create_from_path(pathRid: number): number;

  /**
   * Creates a new Path2D object from SVG path data.
   */
  export function internal_path2d_create_from_svg(svgData: string): number;

  /**
   * Adds a path to another path.
   */
  export function internal_path2d_add_path(
    targetRid: number,
    sourceRid: number,
  ): void;

  /**
   * Tests if a point is inside a path using the specified fill rule.
   */
  export function internal_canvas_is_point_in_path(
    pathRid: number,
    x: number,
    y: number,
    fillRule: string,
  ): boolean;

  /**
   * Tests if a point is inside the stroke of a path.
   */
  export function internal_canvas_is_point_in_stroke(
    pathRid: number,
    x: number,
    y: number,
    lineWidth: number,
  ): boolean;

  /**
   * Clips the current drawing region to the specified path.
   */
  export function internal_canvas_clip(
    canvasRid: number,
    pathRid: number,
  ): void;

  /**
   * Moves the starting point of a Path2D to the specified coordinates.
   */
  export function internal_path2d_move_to(
    pathRid: number,
    x: number,
    y: number,
  ): void;

  /**
   * Adds a straight line to the specified coordinates in a Path2D.
   */
  export function internal_path2d_line_to(
    pathRid: number,
    x: number,
    y: number,
  ): void;

  /**
   * Adds a cubic Bézier curve to a Path2D.
   */
  export function internal_path2d_bezier_curve_to(
    pathRid: number,
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;

  /**
   * Adds a quadratic Bézier curve to a Path2D.
   */
  export function internal_path2d_quadratic_curve_to(
    pathRid: number,
    cpx: number,
    cpy: number,
    x: number,
    y: number,
  ): void;

  /**
   * Adds a circular arc to a Path2D.
   */
  export function internal_path2d_arc(
    pathRid: number,
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise: boolean,
  ): void;

  /**
   * Adds an arc connecting two points to a Path2D.
   */
  export function internal_path2d_arc_to(
    pathRid: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number,
  ): void;

  /**
   * Adds an elliptical arc to a Path2D.
   */
  export function internal_path2d_ellipse(
    pathRid: number,
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise: boolean,
  ): void;

  /**
   * Adds a rectangle to a Path2D.
   */
  export function internal_path2d_rect(
    pathRid: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;

  /**
   * Adds a rounded rectangle to a Path2D.
   */
  export function internal_path2d_round_rect(
    pathRid: number,
    x: number,
    y: number,
    width: number,
    height: number,
    radii: number[],
  ): void;

  /**
   * Closes the current sub-path of a Path2D.
   */
  export function internal_path2d_close_path(pathRid: number): void;

  /**
   * The `internal_canvas_get_stroke_style` function gets the current stroke style of the canvas context.
   * Returns the stroke style as a CSS color string.
   */
  export function internal_canvas_get_stroke_style(rid: number): string;

  /**
   * The `internal_canvas_get_line_width` function gets the current line width of the canvas context.
   * Returns the line width as a number.
   */
  export function internal_canvas_get_line_width(rid: number): number;

  /**
   * The `internal_canvas_get_line_width` function creates a gradient along the line connecting two given coordinates.
   */
  export function internal_canvas_create_linear_gradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): number;

  /**
   * The `internal_canvas_get_line_width` function creates a radial gradient using the size and coordinates of two circles.
   */
  export function internal_canvas_create_radial_gradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): number;

  /**
   * The `internal_canvas_get_line_width` function creates a gradient around a point with given coordinates.
   */
  export function internal_canvas_create_conic_gradient(
    startAngle: number,
    x: number,
    y: number,
  ): number;

  /**
   * The `internal_canvas_gradient_add_color_stop` adds a new color stop to a given canvas gradient.
   */
  export function internal_canvas_gradient_add_color_stop(
    rid: number,
    offset: number,
    color: string,
  ): void;

  /**
   * The `internal_canvas_draw_image` function draws an image onto the canvas.
   */
  export function internal_canvas_draw_image(
    canvas_rid: number,
    image_rid: number,
    sx: number,
    sy: number,
    s_width: number,
    s_height: number,
    dx: number,
    dy: number,
    d_width: number,
    d_height: number,
  ): void;

  /**
   * The `internal_canvas_create_image_data` function creates a new ImageData object with the specified dimensions.
   * Returns the resource ID for the created ImageData.
   */
  export function internal_canvas_create_image_data(
    width: number,
    height: number,
  ): number;

  /**
   * The `internal_canvas_get_image_data` function returns pixel data for a region of the canvas.
   * Returns the resource ID for the created ImageData.
   */
  export function internal_canvas_get_image_data(
    canvas_rid: number,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
  ): number;

  /**
   * The `internal_canvas_put_image_data` function paints data from an ImageData object onto the canvas.
   */
  export function internal_canvas_put_image_data(
    canvas_rid: number,
    image_data_rid: number,
    dx: number,
    dy: number,
  ): void;

  /**
   * The `internal_image_data_get_data` function returns the pixel data of an ImageData object as a JSON array string.
   * Returns a JSON string representation of the pixel data array.
   */
  export function internal_image_data_get_data(rid: number): string;

  /**
   * The `internal_canvas_set_font` function sets the current text font.
   * Uses CSS font syntax (e.g., "16px Arial", "bold 14px 'Times New Roman'").
   */
  export function internal_canvas_set_font(rid: number, font: string): void;

  /**
   * The `internal_canvas_get_font` function gets the current text font.
   * Returns the font as a CSS font string.
   */
  export function internal_canvas_get_font(rid: number): string;

  /**
   * The `internal_canvas_set_text_align` function sets the text alignment.
   */
  export function internal_canvas_set_text_align(
    rid: number,
    align: string,
  ): void;

  /**
   * The `internal_canvas_get_text_align` function gets the text alignment.
   * Returns the text alignment as a string.
   */
  export function internal_canvas_get_text_align(rid: number): string;

  /**
   * The `internal_canvas_set_text_baseline` function sets the text baseline.
   */
  export function internal_canvas_set_text_baseline(
    rid: number,
    baseline: string,
  ): void;

  /**
   * The `internal_canvas_get_text_baseline` function gets the text baseline.
   * Returns the text baseline as a string.
   */
  export function internal_canvas_get_text_baseline(rid: number): string;

  /**
   * The `internal_canvas_set_direction` function sets the text direction.
   */
  export function internal_canvas_set_direction(
    rid: number,
    direction: string,
  ): void;

  /**
   * The `internal_canvas_get_direction` function gets the text direction.
   * Returns the text direction as a string.
   */
  export function internal_canvas_get_direction(rid: number): string;

  export function internal_canvas_set_letter_spacing(rid: number, value: string): void;
  export function internal_canvas_get_letter_spacing(rid: number): string;
  export function internal_canvas_set_word_spacing(rid: number, value: string): void;
  export function internal_canvas_get_word_spacing(rid: number): string;
  export function internal_canvas_set_font_kerning(rid: number, value: string): void;
  export function internal_canvas_get_font_kerning(rid: number): string;
  export function internal_canvas_set_font_stretch(rid: number, value: string): void;
  export function internal_canvas_get_font_stretch(rid: number): string;
  export function internal_canvas_set_font_variant_caps(rid: number, value: string): void;
  export function internal_canvas_get_font_variant_caps(rid: number): string;
  export function internal_canvas_set_text_rendering(rid: number, value: string): void;
  export function internal_canvas_get_text_rendering(rid: number): string;
  export function internal_canvas_set_lang(rid: number, value: string): void;
  export function internal_canvas_get_lang(rid: number): string;

  /**
   * The `internal_canvas_measure_text` function measures the dimensions of the specified text.
   * Returns a JSON string containing TextMetrics data with all measurement properties.
   */
  export function internal_canvas_measure_text(
    rid: number,
    text: string,
  ): string;

  /**
   * The `internal_canvas_fill_text` function draws filled text at the specified position.
   * Optional maxWidth parameter can constrain the text width.
   */
  export function internal_canvas_fill_text(
    rid: number,
    text: string,
    x: number,
    y: number,
    maxWidth?: number,
  ): void;

  /**
   * The `internal_canvas_stroke_text` function draws stroked (outlined) text at the specified position.
   * Optional maxWidth parameter can constrain the text width.
   */
  export function internal_canvas_stroke_text(
    rid: number,
    text: string,
    x: number,
    y: number,
    maxWidth?: number,
  ): void;
}
