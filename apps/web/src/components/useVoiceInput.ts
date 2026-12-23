import { useCallback, useEffect, useRef, useState } from "react";

type Capture = {
  recorder?: MediaRecorder;
  stream?: MediaStream;
  timer?: number;
  send?: boolean;
};

function release(capture: Capture) {
  window.clearInterval(capture.timer);
  if (capture.recorder?.state === "recording") capture.recorder.stop();
  capture.stream?.getTracks().forEach((track) => track.stop());
}

export function useVoiceInput(onSend: (audio: Blob) => void, report: (message: string) => void) {
  const active = useRef<Capture | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "recording" | "sending">("idle");
  const [seconds, setSeconds] = useState(0);

  const cancel = useCallback(() => {
    const capture = active.current;
    if (!capture) return;
    active.current = null;
    release(capture);
    setState("idle");
  }, []);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, [cancel]);

  async function start() {
    if (active.current) return;
    if (!window.isSecureContext)
      return report("Open Genie on localhost or HTTPS to use your microphone.");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
      return report("This browser can’t record audio. Try Chrome or type your request.");
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((type) =>
      MediaRecorder.isTypeSupported(type),
    );
    if (!mimeType)
      return report("Audio recording is unavailable in this browser. Please type your request.");
    const capture: Capture = {};
    active.current = capture;
    report("");
    setSeconds(0);
    setState("starting");
    function fail(message: string) {
      if (active.current !== capture) return;
      cancel();
      report(message);
    }
    try {
      capture.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true },
      });
      // The permission prompt may outlive the conversation or a cancelled recording.
      if (active.current !== capture) return release(capture);
      const recorder = new MediaRecorder(capture.stream, { mimeType, audioBitsPerSecond: 64000 });
      capture.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onerror = () => fail("Recording failed. Check your microphone and try again.");
      recorder.onstop = () => {
        if (active.current !== capture) return;
        if (!capture.send) return fail("Your microphone disconnected. Please try again.");
        const audio = new Blob(chunks, { type: mimeType.split(";")[0] });
        cancel();
        if (!audio.size || audio.size > 950000)
          return report("Please record a short voice message and try again.");
        onSend(audio);
      };
      recorder.start();
      setState("recording");
      const began = performance.now();
      capture.timer = window.setInterval(() => {
        const elapsed = Math.floor((performance.now() - began) / 1000);
        if (elapsed >= 30) return fail("Recording stopped at 30 seconds. Try a shorter request.");
        setSeconds(elapsed);
      }, 250);
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      fail(
        name === "NotAllowedError"
          ? "Allow microphone access in your browser’s site settings, then try again."
          : name === "NotFoundError"
            ? "No microphone found. Connect one and try again."
            : "Can’t start your microphone. Check whether another app is using it.",
      );
    }
  }
  function send() {
    const capture = active.current;
    if (!capture || capture.recorder?.state !== "recording") return;
    capture.send = true;
    setState("sending");
    release(capture);
  }
  return { state, seconds, start, cancel, send };
}
