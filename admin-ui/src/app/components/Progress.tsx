"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

type Line = { seq: number; at: string; level: string; text: string };
type Log = { last: number; lines: Line[] };

// Modal con el log del servidor (/progress) mientras corre una operación. Sólo se abre si tarda más de 1 s.
export function useProgress() {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [lines, result]);

  const track = async (work: () => Promise<string>) => {
    let after = (await api<Log>(`/progress?after=${Number.MAX_SAFE_INTEGER}`).catch(() => ({ last: 0 }))).last;
    const poll = async () => {
      const log = await api<Log>(`/progress?after=${after}`).catch(() => null);
      if (log?.lines.length) { after = log.last; setLines(x => [...x, ...log.lines]); }
    };
    setLines([]); setResult(null); setElapsed(0);
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsed(Date.now() - start);
      if (!dialog.current?.open) dialog.current?.showModal();
      void poll();
    }, 1000);
    let text: string, error = false;
    try { text = await work(); }
    catch (e) { text = e instanceof Error ? e.message : "No se pudo completar la operación."; error = true; }
    clearInterval(timer);
    if (dialog.current?.open) { await new Promise(r => setTimeout(r, 300)); await poll(); } // el "Fin" se registra tras responder
    setElapsed(Date.now() - start); setResult({ text, error });
    return { text, error };
  };

  const view = <dialog ref={dialog} className="progressDialog" onCancel={e => { if (!result) e.preventDefault(); }}>
    <div className="progressHead"><h2>{result ? (result.error ? "Terminó con error" : "Completado") : "Trabajando…"}</h2><span>{Math.round(elapsed / 1000)} s</span></div>
    {!result && <progress />}
    <ol ref={list} className="progressLog">
      {lines.length === 0 && !result && <li>Esperando al servidor…</li>}
      {lines.map(l => <li key={l.seq} className={l.level}><time>{new Date(l.at).toLocaleTimeString()}</time>{l.text}</li>)}
    </ol>
    {result && <p className={result.error ? "progressError" : "progressOk"}>{result.text}</p>}
    <button type="button" disabled={!result} onClick={() => dialog.current?.close()}>Cerrar</button>
  </dialog>;

  return { track, view };
}
