"use client";
import { FormEvent,useEffect,useState } from "react";
import Modal from "@/components/Modal";
import StatusBadge from "@/components/StatusBadge";
import { ROLE_LABELS, type Role } from "@/lib/types";
import { useAppDialog } from "@/components/AppDialogProvider";
import AccountProfileDialog from "@/components/AccountProfileDialog";
import type { AccountIdentity } from "@/lib/account-profile";

const roles = Object.keys(ROLE_LABELS) as Role[];
type AccountRow = AccountIdentity & { id: string; role: Role; secretariat_access: number; unit_name: string | null; is_active: number };

function RoleFields({ role: initialRole, secretariatAccess = false, disabled = false }: {
  role: Role; secretariatAccess?: boolean; disabled?: boolean;
}) {
  const [role, setRole] = useState(initialRole);
  return <>
    <label className="field"><span>Role utama</span>
      <select className="select" name="role" value={role} disabled={disabled} onChange={event => setRole(event.target.value as Role)}>
        {roles.map(value => <option value={value} key={value}>{ROLE_LABELS[value]}</option>)}
      </select>
    </label>
    <div className="field">
      <label className="document-checkbox">
        <input type="checkbox" name="secretariat_access" defaultChecked={secretariatAccess} disabled={disabled || role === "SECRETARIAT"}/>
        Akses Sekretariat tambahan
      </label>
      <span className="hint">Menu Sekretariat akan tersedia di sidebar akun ini.</span>
    </div>
  </>;
}

export default function AdminUsersClient({ activeName, activeEmail }: { activeName: string; activeEmail: string }) {
  const dialog=useAppDialog();
  const [rows,setRows]=useState<AccountRow[]>([]);const [open,setOpen]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
  async function load(){const r=await fetch("/api/admin/users");const j=await r.json();if(j.ok)setRows(j.data);else setError(j.error)}
  const [editing,setEditing]=useState<AccountRow|null>(null);
  const [editingRole, setEditingRole] = useState<AccountRow | null>(null);
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState("");
  useEffect(()=>{void load()},[activeName,activeEmail]);
  async function create(e:FormEvent<HTMLFormElement>){e.preventDefault();const fd=new FormData(e.currentTarget);const r=await fetch("/api/admin/users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...Object.fromEntries(fd),secretariat_access:fd.has("secretariat_access")})});const j=await r.json();if(!r.ok){setError(j.error);return}setOpen(false);setMessage("User berhasil dibuat.");await load()}
  async function toggle(u:AccountRow){const ok=await dialog.confirm({title:u.is_active?"Nonaktifkan User":"Aktifkan User",message:u.is_active?`Akun ${u.name} tidak dapat login sampai diaktifkan kembali.`:`Akun ${u.name} akan dapat login kembali.`,confirmLabel:u.is_active?"Nonaktifkan":"Aktifkan",tone:u.is_active?"danger":"success"});if(!ok)return;const r=await fetch(`/api/admin/users/${u.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({is_active:!u.is_active})});const j=await r.json();if(!r.ok){setError(j.error);return}setMessage(`User ${u.is_active?"dinonaktifkan":"diaktifkan"}.`);await load()}
  async function reset(u:AccountRow){const password=await dialog.prompt({title:"Reset Password",message:`Buat password baru untuk ${u.name}.`,detail:"Password minimal 10 karakter. Aktivitas reset tetap tercatat di Audit Log.",label:"Password baru",inputType:"password",required:true,confirmLabel:"Reset Password"});if(!password)return;if(password.length<10){setError("Password minimal 10 karakter.");return}const r=await fetch(`/api/admin/users/${u.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});const j=await r.json();if(!r.ok){setError(j.error);return}setMessage("Password berhasil direset.")}
  async function changeRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingRole || roleBusy) return;
    const fields = new FormData(event.currentTarget);
    setRoleBusy(true);
    setRoleError("");
    try {
      const response = await fetch(`/api/admin/users/${editingRole.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: fields.get("role"), secretariat_access: fields.has("secretariat_access") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Role belum dapat disimpan.");
      setEditingRole(null);
      setMessage("Role dan akses pengguna tersimpan.");
      await load();
    } catch (cause) {
      setRoleError(cause instanceof Error ? cause.message : "Role belum dapat disimpan.");
    } finally {
      setRoleBusy(false);
    }
  }
  return <main className="page">
    <div className="page-head"><div><h2>User & Role</h2><p>Kelola profil, role, password, dan status akun.</p></div><button className="btn btn-primary" onClick={()=>setOpen(true)}>+ Tambah User</button></div>
    {message&&<div className="success" role="status" style={{marginBottom:12}}>{message}</div>}{error&&<div className="error" style={{marginBottom:12}}>{error}</div>}
    <div className="card"><div className="table-wrap"><table className="table"><thead><tr><th>Nama</th><th>Email</th><th>Role</th><th>Unit</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
      {rows.map(u=><tr key={u.id}><td><b>{u.name}</b>{u.alias && <div><small className="muted">{u.alias}</small></div>}</td><td>{u.email}</td>
        <td><div style={{display:"flex",gap:5,flexWrap:"wrap"}}><span className="badge blue">{ROLE_LABELS[u.role]}</span>{Boolean(u.secretariat_access)&&<span className="badge green">Sekretariat tambahan</span>}</div></td>
        <td>{u.unit_name||"-"}</td><td><StatusBadge status={u.is_active?"ACTIVE":"DISABLED"}/></td><td><div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="btn btn-secondary" onClick={()=>{setError("");setMessage("");setEditing(u)}}>Edit Profil</button><button className="btn btn-secondary" onClick={()=>{setError("");setMessage("");setRoleError("");setEditingRole(u);}}>Role</button><button className="btn btn-secondary" onClick={()=>reset(u)}>Reset Password</button><button className={`btn ${u.is_active?"btn-danger":"btn-success"}`} onClick={()=>toggle(u)}>{u.is_active?"Disable":"Enable"}</button></div></td></tr>)}
    </tbody></table></div></div>
    {editing&&<AccountProfileDialog account={editing} admin onClose={()=>setEditing(null)} onSaved={identity=>{
      setRows(rows=>rows.map(row=>row.id===editing.id?{...row,...identity}:row));
      setMessage("Profil pengguna tersimpan.");
      void load();
    }}/>}
    {editingRole&&<Modal title="Ubah Role" subtitle={editingRole.name} onClose={()=>{if(!roleBusy)setEditingRole(null);}}>
      <form className="form-grid" onSubmit={changeRole}>
        <RoleFields role={editingRole.role} secretariatAccess={Boolean(editingRole.secretariat_access)} disabled={roleBusy}/>
        {roleError&&<p className="error field full" role="alert">{roleError}</p>}
        <div className="field full" style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <button type="button" className="btn btn-secondary" disabled={roleBusy} onClick={()=>setEditingRole(null)}>Batal</button>
          <button className="btn btn-primary" disabled={roleBusy}>{roleBusy?"Menyimpan…":"Simpan Role"}</button>
        </div>
      </form>
    </Modal>}
    {open&&<Modal title="Tambah User" subtitle="Password minimal 10 karakter." onClose={()=>setOpen(false)}><form className="form-grid" onSubmit={create}>
      <div className="field"><label>Nama</label><input className="input" name="name" required/></div>
      <div className="field"><label>Email</label><input className="input" type="email" name="email" required/></div>
      <RoleFields role="STAFF"/>
      <div className="field"><label>Unit</label><input className="input" name="unit_name" maxLength={120}/></div>
      <div className="field full"><label>Alias (nama orang, opsional)</label><input className="input" name="alias" maxLength={150}/></div>
      <div className="field full"><label>Password Awal</label><input className="input" type="password" name="password" minLength={10} required/></div>
      <div className="field full" style={{display:"flex",flexDirection:"row",justifyContent:"flex-end",gap:8}}><button type="button" className="btn btn-secondary" onClick={()=>setOpen(false)}>Batal</button><button className="btn btn-primary">Buat User</button></div>
    </form></Modal>}
  </main>
}
