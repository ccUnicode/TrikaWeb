/**
 * Registro de actividad del panel (tabla admin_audit_log).
 * Nunca debe interrumpir la acción principal: si falla, solo se avisa en consola.
 * No se deben guardar contraseñas ni tokens en `detail`.
 */
import { supabaseAdmin } from "./supabaseAdmin";
import type { AdminContext } from "./adminAuth";

export async function logAdminAction(
  actor: AdminContext | null,
  action: string,
  target: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from("admin_audit_log").insert({
      actor_id: actor?.userId ?? null,
      actor_email: actor?.email ?? null,
      action,
      target,
      detail,
    });

    if (error) {
      console.warn("No se pudo registrar la actividad:", error.message);
    }
  } catch (error) {
    console.warn("No se pudo registrar la actividad:", error);
  }
}
