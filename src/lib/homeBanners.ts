/**
 * Anuncios del carrusel de la página principal (tabla home_banners).
 * Lo usan la página de inicio (lectura pública) y el panel de administración.
 */
import { supabaseAdmin } from "./supabaseAdmin";

export interface HomeBanner {
  id: number;
  kind: "welcome" | "announcement";
  title: string;
  highlight: string | null;
  body: string | null;
  cta_label: string | null;
  cta_href: string | null;
  image_url: string | null;
  image_alt: string | null;
  is_active: boolean;
  starts_on: string | null;
  ends_on: string | null;
  sort_order: number;
}

export type BannerStatus = "active" | "scheduled" | "paused" | "finished";

export const BANNER_COLUMNS =
  "id, kind, title, highlight, body, cta_label, cta_href, image_url, image_alt, is_active, starts_on, ends_on, sort_order";

/** Fecha de hoy (YYYY-MM-DD) en la zona horaria de Lima. */
export function todayInLima(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function bannerStatus(banner: HomeBanner, today: string): BannerStatus {
  if (!banner.is_active) return "paused";
  if (banner.starts_on && banner.starts_on > today) return "scheduled";
  if (banner.ends_on && banner.ends_on < today) return "finished";
  return "active";
}

/**
 * Anuncios que se muestran hoy, en orden. Si la tabla no existe todavía o falla
 * la consulta, devuelve [] y la página usa su banner estático de siempre.
 */
export async function getActiveHomeBanners(): Promise<HomeBanner[]> {
  try {
    const { data, error } = await supabaseAdmin
      .from("home_banners")
      .select(BANNER_COLUMNS)
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true });

    if (error || !data) {
      if (error) console.warn("home_banners no disponible:", error.message);
      return [];
    }

    const today = todayInLima();
    return (data as HomeBanner[]).filter((b) => bannerStatus(b, today) === "active");
  } catch (error) {
    console.warn("No se pudieron cargar los anuncios del inicio:", error);
    return [];
  }
}

const isSafeLink = (v: string) => /^\/(?!\/)/.test(v) || v === "/" || /^https:\/\//.test(v) || /^#[A-Za-z0-9_-]+$/.test(v);
const isSafeImage = (v: string) => /^\/(?!\/)/.test(v) || /^https:\/\//.test(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface BannerInput {
  title: string;
  highlight: string | null;
  body: string | null;
  cta_label: string | null;
  cta_href: string | null;
  image_url: string | null;
  image_alt: string | null;
  starts_on: string | null;
  ends_on: string | null;
}

/** Valida y normaliza los datos enviados desde el formulario del panel. */
export function parseBannerInput(
  raw: Record<string, unknown>,
): { ok: true; value: BannerInput } | { ok: false; error: string } {
  const text = (key: string, max: number): string | null => {
    const v = typeof raw[key] === "string" ? (raw[key] as string).trim() : "";
    return v === "" ? null : v.slice(0, max + 1);
  };

  const title = text("title", 80);
  if (!title) return { ok: false, error: "El título es obligatorio." };
  if (title.length > 80) return { ok: false, error: "El título admite hasta 80 caracteres." };

  const highlight = text("highlight", 80);
  if (highlight && highlight.length > 80) return { ok: false, error: "El título destacado admite hasta 80 caracteres." };

  const body = text("body", 220);
  if (body && body.length > 220) return { ok: false, error: "El texto admite hasta 220 caracteres." };

  const cta_label = text("cta_label", 30);
  const cta_href = text("cta_href", 300);
  if (cta_label && cta_label.length > 30) return { ok: false, error: "El texto del botón admite hasta 30 caracteres." };
  if ((cta_label === null) !== (cta_href === null)) {
    return { ok: false, error: "El botón necesita texto y enlace, o ninguno de los dos." };
  }
  if (cta_href && !isSafeLink(cta_href)) {
    return { ok: false, error: "El enlace debe empezar con /, # o https://." };
  }

  const image_url = text("image_url", 500);
  const image_alt = text("image_alt", 140);
  if (image_url && !isSafeImage(image_url)) {
    return { ok: false, error: "La imagen debe ser una ruta que empiece con / o un enlace https://." };
  }
  if (image_url && !image_alt) {
    return { ok: false, error: "Describe la imagen en el texto alternativo." };
  }
  if (image_alt && image_alt.length > 140) return { ok: false, error: "El texto alternativo admite hasta 140 caracteres." };

  const starts_on = text("starts_on", 10);
  const ends_on = text("ends_on", 10);
  if ((starts_on && !DATE.test(starts_on)) || (ends_on && !DATE.test(ends_on))) {
    return { ok: false, error: "Las fechas deben tener el formato AAAA-MM-DD." };
  }
  if (starts_on && ends_on && ends_on < starts_on) {
    return { ok: false, error: "La fecha de fin no puede ser anterior a la de inicio." };
  }

  return {
    ok: true,
    value: { title, highlight, body, cta_label, cta_href, image_url, image_alt, starts_on, ends_on },
  };
}
