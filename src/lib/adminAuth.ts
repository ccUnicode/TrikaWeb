/**
 * Validación de la sesión del panel de administración.
 *
 * La cookie 'admin_session' guarda el token de Supabase Auth. Para entrar al
 * panel el usuario debe tener app_metadata.role = "admin" (puerta de entrada
 * original) y, desde la migración 37, un rol de equipo en `admin_team`:
 *
 *   - admin:     todo, incluido Equipo y permisos.
 *   - editor:    planchas, cursos, profesores, mallas y banner (sin eliminar).
 *   - moderator: moderación de comentarios y aportes de estudiantes.
 *
 * Compatibilidad: un usuario con app_metadata.role = "admin" que todavía no
 * está en `admin_team` (o si la tabla aún no existe) se trata como
 * administrador activo, para no dejar a nadie fuera al desplegar.
 */
import type { AstroCookies } from "astro";
import { supabaseAdmin } from "./supabaseAdmin";

export type AdminRole = "admin" | "editor" | "moderator";

export interface AdminContext {
  userId: string;
  email: string;
  role: AdminRole;
}

const VALID_ROLES: AdminRole[] = ["admin", "editor", "moderator"];

/**
 * Devuelve quién es la persona con la sesión abierta, o null si el token no
 * es válido, no pertenece al panel o su acceso está desactivado.
 */
export async function getAdminContext(
  cookies: AstroCookies,
): Promise<AdminContext | null> {
  const accessToken = cookies.get("admin_session")?.value?.trim();

  if (!accessToken) {
    return null;
  }

  try {
    const {
      data: { user },
      error,
    } = await supabaseAdmin.auth.getUser(accessToken);

    if (error || !user) {
      return null;
    }

    if (user.app_metadata?.role !== "admin") {
      return null;
    }

    let role: AdminRole = "admin";

    const { data: member, error: memberError } = await supabaseAdmin
      .from("admin_team")
      .select("role, is_active")
      .eq("user_id", user.id)
      .maybeSingle();

    if (memberError) {
      // Migración 37 aún no aplicada: se conserva el comportamiento anterior.
      console.warn("admin_team no disponible, se usa rol admin:", memberError.message);
    } else if (member) {
      if (!member.is_active) {
        return null;
      }

      role = VALID_ROLES.includes(member.role as AdminRole)
        ? (member.role as AdminRole)
        : "editor";
    }

    return { userId: user.id, email: user.email ?? "", role };
  } catch (error) {
    console.error("Error al validar la sesión administrativa:", error);

    return null;
  }
}

/**
 * Verifica la sesión y que el rol esté entre los permitidos.
 * Sin segundo argumento solo pasa el rol "admin", por lo que los endpoints
 * existentes siguen siendo exclusivos de administradores hasta que se abran
 * explícitamente a otros roles.
 */
export async function validateAdminSession(
  cookies: AstroCookies,
  allowedRoles: AdminRole[] = ["admin"],
): Promise<boolean> {
  const context = await getAdminContext(cookies);

  return !!context && allowedRoles.includes(context.role);
}
