import { defineBoot } from "#q-app";

// https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/message_event
export default defineBoot(({ router }) => {
  navigator.serviceWorker?.addEventListener("message", event => {
    const data = event.data as { type?: string; url?: unknown } | null;
    if (data?.type === "open-channel" && typeof data.url === "string") {
      void router.push(data.url);
    }
  });
});
