"use client";

import { FormEvent, useEffect, useState } from "react";
import { api, Run } from "../lib/api";

type Usuario = { id: number; usuario: string; nombre: string; activo: boolean; creado: string; idSector: number | null; sector: string | null };
type Sector = { id: number; nombre: string };
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export default function UsuariosInternosPanel({ busy, run }: { busy: boolean; run: Run }) {
  const [items, setItems] = useState<Usuario[]>([]);
  const [sectores, setSectores] = useState<Sector[]>([]);
  // sector: "" = sin elegir, "0" = departamento. Se exige elegir: el departamento ve datos de Fonasa.
  const [draft, setDraft] = useState({ usuario: "", nombre: "", password: "", sector: "" });
  const load = () => api<Usuario[]>("/usuarios-internos").then(setItems).catch(() => setItems([]));
  useEffect(() => { void load(); void api<Sector[]>("/sectores").then(setSectores).catch(() => setSectores([])); }, []);

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api("/usuarios-internos", json("POST", { usuario: draft.usuario, nombre: draft.nombre, password: draft.password, idSector: Number(draft.sector) || null })); setDraft({ usuario: "", nombre: "", password: "", sector: "" }); await load(); }, `Usuario ${draft.usuario} creado.`);
  };
  const update = (u: Usuario, changes: Partial<{ activo: boolean; password: string }>, msg: string) =>
    void run(async () => { await api(`/usuarios-internos/${u.id}`, json("PUT", { nombre: u.nombre, activo: u.activo, ...changes })); await load(); }, msg);
  const resetPassword = (u: Usuario) => { const password = prompt(`Nueva contraseña para ${u.usuario} (mínimo 8 caracteres):`); if (password) update(u, { password }, `Contraseña de ${u.usuario} actualizada.`); };
  const changeSector = (u: Usuario, value: string) => {
    const idSector = Number(value) || null;
    if (!idSector && !confirm(`${u.usuario} pasará a ser cuenta del departamento: verá el panel interno (RUT/Fonasa) y las entregas de todos los sectores. ¿Continuar?`)) return;
    void run(async () => { await api(`/usuarios-internos/${u.id}/sector`, json("PUT", { idSector })); await load(); }, `Acceso de ${u.usuario} actualizado.`);
  };
  const remove = (u: Usuario) => { if (confirm(`¿Eliminar el usuario ${u.usuario}?`)) void run(async () => { await api(`/usuarios-internos/${u.id}`, { method: "DELETE" }); await load(); }, `Usuario ${u.usuario} eliminado.`); };

  return <section className="query">
    <h2>Usuarios internos y de sector</h2>
    <p>Acceso a las herramientas internas del sitio (<code>/Interno</code>: comprobador de RUT, etc.) para el departamento, o a la carga de estadísticas (<code>/EnviarREM</code>) para una cuenta de sector. Los cambios rigen en el sitio al publicar la configuración.</p>
    <form className="filters" onSubmit={create}>
      <label>Usuario<input required minLength={3} autoComplete="off" value={draft.usuario} onChange={e => setDraft({ ...draft, usuario: e.target.value })} /></label>
      <label>Nombre<input required value={draft.nombre} onChange={e => setDraft({ ...draft, nombre: e.target.value })} /></label>
      <label>Contraseña<input type="password" required minLength={8} autoComplete="new-password" value={draft.password} onChange={e => setDraft({ ...draft, password: e.target.value })} /></label>
      <label>Acceso<select required value={draft.sector} onChange={e => setDraft({ ...draft, sector: e.target.value })}><option value="" disabled>Selecciona...</option><option value="0">Departamento</option>{sectores.map(s => <option key={s.id} value={s.id}>Sector {s.nombre}</option>)}</select></label>
      <button disabled={busy}>Crear usuario</button>
    </form>
    <div className="reportTable">{items.map(u => <article key={u.id}>
      <div><strong>{u.usuario}</strong><small>{u.nombre} · {u.idSector ? `sector ${u.sector}` : "departamento"} · {u.activo ? "activo" : "desactivado"} · creado {new Date(u.creado).toLocaleDateString("es-CL")}</small></div>
      <div className="actions">
        <select aria-label={`Acceso de ${u.usuario}`} style={{ width: "auto" }} disabled={busy} value={u.idSector ?? 0} onChange={e => changeSector(u, e.target.value)}><option value={0}>Departamento</option>{sectores.map(s => <option key={s.id} value={s.id}>Sector {s.nombre}</option>)}</select>
        <button type="button" className="ghost" disabled={busy} onClick={() => update(u, { activo: !u.activo }, `Usuario ${u.usuario} ${u.activo ? "desactivado" : "activado"}.`)}>{u.activo ? "Desactivar" : "Activar"}</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => resetPassword(u)}>Cambiar contraseña</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => remove(u)}>Eliminar</button>
      </div>
    </article>)}</div>
  </section>;
}
