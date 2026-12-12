export const prerender = false;

import type { APIRoute } from "astro";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { getAdminContext, type AdminRole } from "../../../lib/adminAuth";
import { logAdminAction } from "../../../lib/adminAudit";

/**
 * Equipo y permisos del panel. Solo el rol "admin".
 *   GET    lista el equipo y la actividad reciente.
 *   POST   crea un acceso: { username, role, password, display_name? }.
 *          El correo de acceso es <username>@trikaweb.local.
 *   PATCH  { user_id, role? , is_active? , password? }.
 *   DELETE { user_id } quita a la persona del equipo y elimina su acceso.
 *
 * Reglas: nadie puede desactivarse, quitarse ni cambiar su propio rol, y
 * siempre debe quedar al menos un administrador activo.
 * Las contraseñas nunca se devuelven ni se registran.
 */
const ROLES: AdminRole[] = ["admin", "editor", "moderator"];
const DOMAIN = "trikaweb.local";
const BAN_FOREVER = "876000h";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function authorize(cookies: Parameters<typeof getAdminContext>[0]) {
  const ctx = await getAdminContext(cookies);
  return ctx && ctx.role === "admin" ? ctx : null;
}

async function activeAdminCount(excludeUserId?: string): Promise<number> {
  let query = supabaseAdmin
    .from("admin_team")
    .select("user_id", { count: "exact", head: true })
    .eq("role", "admin")
    .eq("is_active", true);
  if (excludeUserId) query = query.neq("user_id", excludeUserId);
  const { count } = await query;
  return count ?? 0;
}

export const GET: APIRoute = async ({ cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  // Administradores anteriores a la migración que aún no estén en la tabla.
  const { data: users } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const legacy = (users?.users ?? []).filter((u) => u.app_metadata?.role === "admin" && u.email);
  if (legacy.length) {
    await supabaseAdmin.from("admin_team").upsert(
      legacy.map((u) => ({
        user_id: u.id,
        email: u.email as string,
        display_name: (u.email as string).split("@")[0],
        role: "admin",
        is_active: true,
      })),
      { onConflict: "user_id", ignoreDuplicates: true },
    );
  }

  const [{ data: members, error }, { data: log }] = await Promise.all([
    supabaseAdmin
      .from("admin_team")
      .select("user_id, email, display_name, role, is_active, created_at, deactivated_at")
      .order("created_at", { ascending: true }),
    supabaseAdmin
      .from("admin_audit_log")
      .select("id, actor_email, action, target, detail, created_at")
      .order("created_at", { ascending: false })
      .limit(30),
  ]);

  if (error) {
    console.error("Error al listar el equipo:", error);
    return json({ ok: false, error: "No se pudo cargar el equipo" }, 500);
  }

  return json({ ok: true, me: ctx.userId, members: members ?? [], log: log ?? [] });
};

export const POST: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const username = String(body?.username ?? "").trim().toLowerCase();
  const role = String(body?.role ?? "") as AdminRole;
  const password = String(body?.password ?? "");
  const displayName = String(body?.display_name ?? "").trim().slice(0, 80);

  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(username) || username.length < 3 || username.length > 40) {
    return json({ ok: false, error: "Usuario inválido: 3 a 40 caracteres, solo letras, números, punto, guion o guion bajo." }, 400);
  }
  if (!ROLES.includes(role)) return json({ ok: false, error: "Rol inválido" }, 400);
  if (password.length < 10 || password.length > 72) {
    return json({ ok: false, error: "La contraseña debe tener entre 10 y 72 caracteres." }, 400);
  }

  const email = `${username}@${DOMAIN}`;

  const { data: existing } = await supabaseAdmin.from("admin_team").select("user_id").eq("email", email).maybeSingle();
  if (existing) return json({ ok: false, error: "Ya existe un acceso con ese usuario." }, 409);

  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { role: "admin" },
  });

  if (createError || !created?.user) {
    console.error("Error al crear el usuario del equipo:", createError?.message);
    return json({ ok: false, error: "No se pudo crear el acceso." }, 500);
  }

  const { error: rowError } = await supabaseAdmin.from("admin_team").insert({
    user_id: created.user.id,
    email,
    display_name: displayName || username,
    role,
    is_active: true,
    created_by: ctx.userId,
  });

  if (rowError) {
    console.error("Error al registrar al miembro del equipo:", rowError);
    await supabaseAdmin.auth.admin.deleteUser(created.user.id);
    return json({ ok: false, error: "No se pudo registrar el acceso." }, 500);
  }

  await logAdminAction(ctx, "team.create", `team:${email}`, { role });
  return json({ ok: true, member: { user_id: created.user.id, email, role } }, 201);
};

export const PATCH: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const userId = String(body?.user_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return json({ ok: false, error: "Solicitud inválida" }, 400);

  const { data: member } = await supabaseAdmin
    .from("admin_team")
    .select("user_id, email, role, is_active")
    .eq("user_id", userId)
    .maybeSingle();
  if (!member) return json({ ok: false, error: "La persona no está en el equipo." }, 404);

  const isSelf = userId === ctx.userId;
  const patch: Record<string, unknown> = {};
  const actions: string[] = [];

  if (typeof body?.role === "string") {
    const role = body.role as AdminRole;
    if (!ROLES.includes(role)) return json({ ok: false, error: "Rol inválido" }, 400);
    if (isSelf && role !== member.role) return json({ ok: false, error: "No puedes cambiar tu propio rol." }, 400);
    if (member.role === "admin" && role !== "admin" && member.is_active && (await activeAdminCount(userId)) === 0) {
      return json({ ok: false, error: "Debe quedar al menos un administrador activo." }, 400);
    }
    if (role !== member.role) {
      patch.role = role;
      actions.push("team.role");
    }
  }

  if (typeof body?.is_active === "boolean" && body.is_active !== member.is_active) {
    if (isSelf) return json({ ok: false, error: "No puedes desactivar tu propio acceso." }, 400);
    if (!body.is_active && member.role === "admin" && (await activeAdminCount(userId)) === 0) {
      return json({ ok: false, error: "Debe quedar al menos un administrador activo." }, 400);
    }
    patch.is_active = body.is_active;
    patch.deactivated_at = body.is_active ? null : new Date().toISOString();
    actions.push(body.is_active ? "team.enable" : "team.disable");

    const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      ban_duration: body.is_active ? "none" : BAN_FOREVER,
    });
    if (banError) {
      console.error("Error al cambiar el bloqueo del acceso:", banError.message);
      return json({ ok: false, error: "No se pudo cambiar el acceso." }, 500);
    }
  }

  if (typeof body?.password === "string" && body.password !== "") {
    if (body.password.length < 10 || body.password.length > 72) {
      return json({ ok: false, error: "La contraseña debe tener entre 10 y 72 caracteres." }, 400);
    }
    const { error: pwError } = await supabaseAdmin.auth.admin.updateUserById(userId, { password: body.password });
    if (pwError) {
      console.error("Error al restablecer la contraseña:", pwError.message);
      return json({ ok: false, error: "No se pudo restablecer la contraseña." }, 500);
    }
    actions.push("team.password");
  }

  if (Object.keys(patch).length) {
    const { error } = await supabaseAdmin.from("admin_team").update(patch).eq("user_id", userId);
    if (error) {
      console.error("Error al actualizar al miembro del equipo:", error);
      return json({ ok: false, error: "No se pudo guardar el cambio." }, 500);
    }
  }

  if (!actions.length) return json({ ok: true, unchanged: true });
  for (const action of actions) {
    await logAdminAction(ctx, action, `team:${member.email}`, action === "team.role" ? { role: patch.role } : {});
  }
  return json({ ok: true });
};

export const DELETE: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const userId = String(body?.user_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return json({ ok: false, error: "Solicitud inválida" }, 400);
  if (userId === ctx.userId) return json({ ok: false, error: "No puedes quitarte a ti mismo del equipo." }, 400);

  const { data: member } = await supabaseAdmin
    .from("admin_team")
    .select("user_id, email, role, is_active")
    .eq("user_id", userId)
    .maybeSingle();
  if (!member) return json({ ok: false, error: "La persona no está en el equipo." }, 404);

  if (member.role === "admin" && member.is_active && (await activeAdminCount(userId)) === 0) {
    return json({ ok: false, error: "Debe quedar al menos un administrador activo." }, 400);
  }

  const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
  if (deleteError) {
    console.error("Error al eliminar el acceso:", deleteError.message);
    return json({ ok: false, error: "No se pudo eliminar el acceso." }, 500);
  }

  await supabaseAdmin.from("admin_team").delete().eq("user_id", userId);
  await logAdminAction(ctx, "team.remove", `team:${member.email}`);
  return json({ ok: true });
};
