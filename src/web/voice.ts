// Voice in and voice out (SANDBOX.md 2.6). Neither decides anything: speech in ends as text in the box,
// speech out is the sound of a sentence that is already on screen.

const MAX_MS = 15_000;

export type Recording = {
  /** End now and transcribe. Safe to call more than once. */
  stop(): void;
  /** The transcript. Rejects with an Error whose message is for the person. */
  text: Promise<string>;
};

/** Starts listening. onLevel gets the loudness, 0 to 1, about sixty times a second. Rejects when the microphone is refused. */
export async function recordVoice(onLevel: (level: number) => void, onStopped: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices?.getUserMedia({ audio: true }).catch(() => null);
  if (!stream) throw new Error("Нема дозвола за микрофонот. Дозволи го во прелистувачот или напиши ја наредбата.");
  const type = ["audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);

  const audio = new AudioContext();
  const analyser = new AnalyserNode(audio, { fftSize: 512 });
  audio.createMediaStreamSource(stream).connect(analyser);
  const wave = new Float32Array(analyser.fftSize);
  let frame = 0;
  const meter = () => {
    analyser.getFloatTimeDomainData(wave);
    onLevel(Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) * 5));
    frame = requestAnimationFrame(meter);
  };
  meter();

  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const timer = setTimeout(stop, MAX_MS);
  const text = new Promise<void>((done) => (recorder.onstop = () => done())).then(async () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    for (const track of stream.getTracks()) track.stop();
    void audio.close();
    onStopped();
    const body = new Blob(chunks, { type: recorder.mimeType });
    const res = await fetch("/api/stt", { method: "POST", headers: { "content-type": recorder.mimeType.split(";")[0] || "audio/webm" }, body }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { text?: string; error?: { message_mk?: string } } | null;
    const heard = res?.ok ? json?.text?.trim() : "";
    if (!heard) throw new Error(json?.error?.message_mk ?? (res?.ok ? "Не те разбрав. Кажи ја наредбата уште еднаш." : "Говорот сега не работи. Напиши ја наредбата."));
    return heard;
  });
  recorder.start();
  return { stop, text };
}

/** One voice at a time: a new sentence replaces the one still playing. A failure is silent, the text is on screen. */
export function createSpeaker(onSpeaking: (on: boolean) => void): { say(text: string): void; stop(): void } {
  let current: AbortController | null = null;
  // Safari lets a page play sound later only through an element that was first played inside a tap.
  const audio = new Audio();
  const unlock = () => {
    if (audio.src) return;
    audio.src = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
    audio.play().catch(() => {});
  };
  for (const type of ["pointerup", "keydown"]) addEventListener(type, unlock, { once: true, capture: true });
  const stop = () => {
    current?.abort();
    current = null;
  };
  return {
    stop,
    say(text) {
      stop();
      const mine = (current = new AbortController());
      const { signal } = mine;
      void (async () => {
        const res = await fetch("/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal });
        if (!res.ok) return;
        const url = URL.createObjectURL(await res.blob());
        const end = () => {
          audio.pause();
          URL.revokeObjectURL(url);
          onSpeaking(false);
        };
        if (signal.aborted) return URL.revokeObjectURL(url);
        audio.src = url;
        signal.addEventListener("abort", end, { once: true });
        audio.onended = audio.onerror = () => mine.abort();
        await audio.play().then(() => !signal.aborted && onSpeaking(true), end);
      })().catch(() => {});
    },
  };
}
