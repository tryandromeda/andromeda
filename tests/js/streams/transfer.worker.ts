const scope = globalThis as any;
scope.onmessage = async ({ data }: MessageEvent) => {
  try {
    if (data.kind === "duplex") {
      const stream = new WritableStream({
        write(value) {
          scope.postMessage({ receipt: value });
        },
      });
      scope.postMessage({ stream }, [stream]);
      for await (const chunk of data.stream) {
        if (chunk.n !== 1) throw new Error("Concurrent source changed");
      }
    } else if (data.kind === "echo") {
      scope.postMessage({ stream: data.stream }, [data.stream]);
    } else if (data.kind === "consume" || data.kind === "slow-consume") {
      if (data.kind === "slow-consume") {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const chunks = [];
      for await (const chunk of data.stream) chunks.push(chunk);
      scope.postMessage({ chunks });
    } else if (data.kind === "write") {
      const writer = data.stream.getWriter();
      await writer.write({ value: 7 });
      await writer.write(new Uint8Array([8, 9]));
      await writer.close();
      scope.postMessage({ done: true });
    } else if (data.kind === "create") {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue("worker");
          controller.close();
        },
      });
      scope.postMessage({ stream }, [stream]);
    } else if (data.kind === "cancel") {
      await data.stream.cancel({ cancelled: true });
      scope.postMessage({ done: true });
    } else if (data.kind === "abort") {
      await data.stream.abort({ aborted: true });
      scope.postMessage({ done: true });
    } else if (data.kind === "pending") {
      const stream = new ReadableStream();
      scope.postMessage({ stream }, [stream]);
    } else if (data.kind === "sink-error") {
      const stream = new WritableStream({
        write() {
          throw new Error("sink failed");
        },
      });
      scope.postMessage({ stream }, [stream]);
    } else if (data.kind === "source-error") {
      const stream = new ReadableStream({
        start(controller) {
          controller.error(new Error("source failed"));
        },
      });
      scope.postMessage({ stream }, [stream]);
    } else if (data.kind === "transform") {
      const stream = new TransformStream({
        transform(value, controller) {
          controller.enqueue(value * 3);
        },
      });
      scope.postMessage({ stream }, [stream]);
    } else if (data.kind === "close") {
      scope.close();
    }
  } catch (error) {
    scope.postMessage({ failure: String(error) });
  }
};
