"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { SessionUser } from "@/lib/types";
import { ROLE_LABELS } from "@/lib/types";
import WorkflowNotifications from "@/components/WorkflowNotifications";
import AccountProfileDialog from "@/components/AccountProfileDialog";
import AccountSwitcher, { ACCOUNT_SWITCH_EVENT, RestoreAccountButton } from "@/components/AccountSwitcher";
import { REGISTER_ACC_PATH, REGISTER_ACC_ROLES } from "@/lib/register-acc-types";
import { canHandleSecretariat, SECRETARIAT_PATH } from "@/lib/correspondence-workflow";

type Item = { href:string; label:string; icon:string; roles?:string[] };

export default function AppShell({ user, rootName, targetId, children }: {
  user: SessionUser;
  rootName: string | null;
  targetId: string | null;
  children: React.ReactNode;
}) {
  const pathname=usePathname();
  const router=useRouter();
  const [open,setOpen]=useState(false);
  const [profileOpen,setProfileOpen]=useState(false);

  useEffect(() => {
    if (!rootName) return;
    function accountChanged(event: StorageEvent) {
      if (event.key === ACCOUNT_SWITCH_EVENT) window.location.reload();
    }
    function restoreFromHistory(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("storage", accountChanged);
    window.addEventListener("pageshow", restoreFromHistory);
    return () => {
      window.removeEventListener("storage", accountChanged);
      window.removeEventListener("pageshow", restoreFromHistory);
    };
  }, [rootName]);

  const groups:{label:string;items:Item[]}[]=[
    {label:"Utama",items:[{href:"/dashboard",label:"Dashboard",icon:"⌂"}]},
    {label:"Persuratan",items:[
      {href:"/letters/incoming",label:"Surat Masuk",icon:"✉"},
      {href:"/letters/internal",label:"Nota Dinas",icon:"↥"},
      {href:"/letters/outgoing",label:"Surat Keluar",icon:"⇢"},
      {href:REGISTER_ACC_PATH,label:"Register ACC",icon:"▤",roles:REGISTER_ACC_ROLES},
      ...(canHandleSecretariat(user) ? [{href:SECRETARIAT_PATH,label:"Sekretariat",icon:"▤"}] : []),
      {href:"/dispositions",label:"Disposisi",icon:"↗"},
      {href:"/archive",label:"Arsip Dokumen",icon:"▰"},
    ]},
    {label:"Keuangan",items:[
      {href:"/bpk",label:"Bukti Pengeluaran (BPK)",icon:"▤"},
      {href:"/finance",label:"Ringkasan & Dokumen",icon:"▥",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/receivables",label:"Piutang",icon:"⇢",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/payables",label:"Utang",icon:"⇠",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/aging",label:"Aging & Jatuh Tempo",icon:"⌛",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
    ]},
    {label:"Perbankan",items:[
      {href:"/finance/bank-statement",label:"Rekening Koran",icon:"▤",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/bank-statement/details",label:"Rincian Rekening Koran",icon:"≡",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/bank-statement/import",label:"Impor Rekening Koran",icon:"↑",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
      {href:"/finance/bank-statement/documents",label:"Dokumen Bank",icon:"▰",roles:["ROOT_ADMIN","FINANCE","MANAGER","DIRECTOR_OPS","PRESIDENT_DIRECTOR"]},
    ]},
    {label:"Administrasi",items:[
      {href:"/admin/users",label:"User & Role",icon:"♟",roles:["ROOT_ADMIN"]},
      {href:"/admin/number-formats",label:"Jenis & Format Surat",icon:"#",roles:["ROOT_ADMIN"]},
      {href:"/admin/correspondence-settings",label:"Pengaturan Persuratan",icon:"⚙",roles:["ROOT_ADMIN"]},
      {href:"/audit",label:"Audit Log",icon:"▤",roles:["ROOT_ADMIN"]},
    ]}
  ];

  async function logout(){
    await fetch("/api/auth/logout",{method:"POST"});
    router.push("/login");
    router.refresh();
  }

  const visibleItems = groups.flatMap(g=>g.items.filter(i=>!i.roles||i.roles.includes(user.role)));
  const activeHref = visibleItems
    .filter(i=>pathname===i.href || pathname.startsWith(i.href+"/"))
    .sort((a,b)=>b.href.length-a.href.length)[0]?.href || "";

  return <div className="app-shell">
    {open && <div onClick={()=>setOpen(false)} style={{position:"fixed",inset:0,background:"rgba(5,18,42,.5)",zIndex:25}}/>}
    <aside className={`sidebar ${open?"open":""}`}>
      <div className="brand">
        <img src="/aru-logo.png" alt="ARU"/>
        <div><b>SIAP ARU</b><small>Sistem Informasi ARU Terintegrasi</small></div>
      </div>
      {groups.map(g=>{
        const visible=g.items.filter(i=>!i.roles||i.roles.includes(user.role));
        if(!visible.length) return null;
        return <div className="nav-group" key={g.label}>
          <div className="nav-label">{g.label}</div>
          {visible.map(i=>{
            const active=activeHref===i.href;
            return <a className={`nav-link ${active?"active":""}`} href={i.href} key={i.href} onClick={()=>setOpen(false)}>
              <span className="nav-icon">{i.icon}</span>{i.label}
            </a>
          })}
        </div>
      })}
      <div className="sidebar-note">
        <b>{ROLE_LABELS[user.role]}</b>
        <p>{user.unit_name || "PT Aru Raharja"}<br/>{user.email}</p>
      </div>
    </aside>
    <div className="main-area">
      <header className={rootName ? "topbar account-switch-enabled" : "topbar"}>
        <div style={{display:"flex",alignItems:"center",gap:10}}>
          <button className="icon-btn mobile-menu" onClick={()=>setOpen(true)}>☰</button>
          <div className="top-title"><h1>SIAP ARU</h1><p>Persuratan, Disposisi, dan Informasi Keuangan</p></div>
        </div>
        <div className="top-right">
          <WorkflowNotifications/>
          {rootName && <AccountSwitcher targetId={targetId}/>}
          <button type="button" className="user-chip profile-chip" aria-label="Profil Saya" title="Profil Saya" onClick={()=>setProfileOpen(true)}>
            <span className="avatar">{user.name.slice(0,2).toUpperCase()}</span>
            <span className="profile-chip-name"><b>{user.name}</b><small>{user.alias || ROLE_LABELS[user.role]}</small></span>
          </button>
          <button className="btn btn-secondary" onClick={logout}>Keluar</button>
        </div>
      </header>
      {targetId && <div className="account-mode-banner">
        <div>
          <div><strong>Mode akun</strong> · {user.name} · {ROLE_LABELS[user.role]}{user.unit_name ? ` · ${user.unit_name}` : ""}</div>
          <small>{user.email} · Diakses oleh {rootName}</small>
        </div>
        <RestoreAccountButton targetId={targetId}>Kembali ke Root Admin</RestoreAccountButton>
      </div>}
      {profileOpen && <AccountProfileDialog key={user.id} account={user} onClose={()=>setProfileOpen(false)}/>}
      {children}
    </div>
  </div>;
}
