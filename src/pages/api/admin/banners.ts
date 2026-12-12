export const prerender = false;

import type { APIRoute } from "astro";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { getAdminContext } from "../../../lib/adminAuth";
import { logAdminAction } from "../../../lib/adminAudit";
import {
  BANNER_COLUMNS,
  bannerStatus,
  parseBannerInput,
  todayInLima,
  type HomeBanner,
} from "../../../lib/homeBanners";

/**
 * Anuncios del carrusel de inicio.
 *   GET    lista todos con su estado de hoy.
 *   POST   crea (sin id) o edita (con id) un anuncio.
 *   PATCH  { id, is_active } activa/pausa · { ids: [...] } reordena.
 *   DELETE { id } elimina un anuncio (el de bienvenida no se elimina).
 * Roles: admin y editor.
 */
const ROLES = ["admin", "editor"] as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function authorize(cookies: Parameters<typeof getAdminContext>[0]) {
  const ctx = await getAdminContext(cookies);
  if (!ctx || !(ROLES as readonly string[]).includes(ctx.role)) return null;
  return ctx;
}

export const GET: APIRoute = async ({ cookies }) => {
  if (!(await authorize(cookies))) return json({ ok: false, error: "No autorizado" }, 401);

  const { data, error } = await supabaseAdmin
    .from("home_banners")
    .select(BANNER_COLUMNS)
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });

  if (error) {
    console.error("Error al listar anuncios:", error);
    return json({ ok: false, error: "No se pudieron cargar los anuncios" }, 500);
  }

  const today = todayInLima();
  const banners = (data as HomeBanner[]).map((b) => ({ ...b, status: bannerStatus(b, today) }));
  return json({ ok: true, today, banners });
};

export const POST: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ ok: false, error: "Solicitud inválida" }, 400);

  const parsed = parseBannerInput(body as Record<string, unknown>);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  const id = Number((body as Record<string, unknown>).id);

  if (Number.isInteger(id) && id > 0) {
    const { data, error } = await supabaseAdmin
      .from("home_banners")
      .update({ ...parsed.value, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select(BANNER_COLUMNS)
      .maybeSingle();

    if (error || !data) {
      console.error("Error al editar anuncio:", error);
      return json({ ok: false, error: "No se pudo guardar el anuncio" }, 500);
    }
    await logAdminAction(ctx, "banner.update", `banner:${id}`, { title: parsed.value.title });
    return json({ ok: true, banner: data });
  }

  const { data: last } = await supabaseAdmin
    .from("home_banners")
    .select("sort_order")
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data, error } = await supabaseAdmin
    .from("home_banners")
    .insert({
      ...parsed.value,
      kind: "announcement",
      is_active: false,
      sort_order: (last?.sort_order ?? 0) + 1,
    })
    .select(BANNER_COLUMNS)
    .single();

  if (error || !data) {
    console.error("Error al crear anuncio:", error);
    return json({ ok: false, error: "No se pudo crear el anuncio" }, 500);
  }
  await logAdminAction(ctx, "banner.create", `banner:${data.id}`, { title: parsed.value.title });
  return json({ ok: true, banner: data }, 201);
};

export const PATCH: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return json({ ok: false, error: "Solicitud inválida" }, 400);

  if (Array.isArray(body.ids)) {
    const ids = body.ids.map(Number);
    if (!ids.length || ids.some((n) => !Number.isInteger(n) || n <= 0) || new Set(ids).size !== ids.length) {
      return json({ ok: false, error: "Orden inválido" }, 400);
    }
    for (let i = 0; i < ids.length; i += 1) {
      const { error } = await supabaseAdmin.from("home_banners").update({ sort_order: i }).eq("id", ids[i]);
      if (error) {
        console.error("Error al reordenar anuncios:", error);
        return json({ ok: false, error: "No se pudo guardar el orden" }, 500);
      }
    }
    await logAdminAction(ctx, "banner.reorder", "banner:*", { ids });
    return json({ ok: true });
  }

  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0 || typeof body.is_active !== "boolean") {
    return json({ ok: false, error: "Solicitud inválida" }, 400);
  }

  const { error } = await supabaseAdmin
    .from("home_banners")
    .update({ is_active: body.is_active, updated_at: new Date().toISOString() })
    .eq("id", id);

  if (error) {
    console.error("Error al cambiar estado del anuncio:", error);
    return json({ ok: false, error: "No se pudo actualizar el anuncio" }, 500);
  }
  await logAdminAction(ctx, body.is_active ? "banner.enable" : "banner.disable", `banner:${id}`);
  return json({ ok: true });
};

export const DELETE: APIRoute = async ({ request, cookies }) => {
  const ctx = await authorize(cookies);
  if (!ctx) return json({ ok: false, error: "No autorizado" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: "Solicitud inválida" }, 400);

  const { data: target } = await supabaseAdmin
    .from("home_banners")
    .select("id, kind, title")
    .eq("id", id)
    .maybeSingle();

  if (!target) return json({ ok: false, error: "El anuncio no existe" }, 404);
  if (target.kind === "welcome") {
    return json({ ok: false, error: "El banner de bienvenida no se elimina; puedes pausarlo." }, 400);
  }

  const { error } = await supabaseAdmin.from("home_banners").delete().eq("id", id);
  if (error) {
    console.error("Error al eliminar anuncio:", error);
    return json({ ok: false, error: "No se pudo eliminar el anuncio" }, 500);
  }
  await logAdminAction(ctx, "banner.delete", `banner:${id}`, { title: target.title });
  return json({ ok: true });
};
