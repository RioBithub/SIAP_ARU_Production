import crypto from "crypto";
import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2";
import { getCurrentUser, hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditLog } from "@/lib/audit";
import { profileOptional } from "@/lib/account-profile";
import { required } from "@/lib/http";
import { ROLE_LABELS, type Role } from "@/lib/types";

const ROLES = Object.keys(ROLE_LABELS) as Role[];
export async function GET(){
  const user=await getCurrentUser(); if(!user) return NextResponse.json({ok:false,error:"Unauthorized"},{status:401});
  if(user.role!=="ROOT_ADMIN") return NextResponse.json({ok:false,error:"Forbidden"},{status:403});
  const [rows]=await db.query<RowDataPacket[]>(`SELECT id,name,alias,email,role,secretariat_access,unit_name,is_active,created_at,updated_at FROM siap_users ORDER BY name ASC`);
  return NextResponse.json({ok:true,data:rows});
}
export async function POST(request:Request){
  const user=await getCurrentUser(); if(!user) return NextResponse.json({ok:false,error:"Unauthorized"},{status:401});
  if(user.role!=="ROOT_ADMIN") return NextResponse.json({ok:false,error:"Forbidden"},{status:403});
  try{
    const b=await request.json(); const role=required(b.role,"Role",40) as Role;
    if(!ROLES.includes(role)) throw new Error("Role tidak valid.");
    if(b.secretariat_access!==undefined&&typeof b.secretariat_access!=="boolean") throw new Error("Pilihan akses Sekretariat tidak valid.");
    const secretariatAccess=role!=="SECRETARIAT"&&b.secretariat_access===true;
    const id=crypto.randomUUID(); const email=required(b.email,"Email",190).toLowerCase(); const password=required(b.password,"Password",200);
    await db.execute(`INSERT INTO siap_users(id,name,email,password_hash,role,unit_name,alias,secretariat_access,is_active) VALUES(?,?,?,?,?,?,?,?,1)`,
      [id,required(b.name,"Nama",150),email,await hashPassword(password),role,profileOptional(b.unit_name,"Unit",120),profileOptional(b.alias,"Alias",150),Number(secretariatAccess)]);
    await auditLog({user,action:"USER_CREATE",entityType:"USER",entityId:id,metadata:{email,role,secretariat_access:secretariatAccess},request});
    return NextResponse.json({ok:true,data:{id}},{status:201});
  }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:"Gagal membuat user."},{status:400});}
}
