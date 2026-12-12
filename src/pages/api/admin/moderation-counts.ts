export const prerender = false;

import type { APIRoute } from "astro";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { validateAdminSession } from "../../../lib/adminAuth";

export const POST: APIRoute = async ({ cookies }) => {
    const isValid = await validateAdminSession(cookies, ["admin", "moderator"]);
    if (!isValid) {
        return new Response(
            JSON.stringify({ ok: false, error: "Sesión inválida" }),
            { status: 401, headers: { "Content-Type": "application/json" } }
        );
    }

    const teacherPromise = supabaseAdmin
        .from("teacher_ratings")
        .select("id", { count: "exact", head: true })
        .eq("needs_review", true)
        .eq("is_hidden", false);

    const sheetPromise = supabaseAdmin
        .from("sheet_feedback")
        .select("id", { count: "exact", head: true })
        .eq("needs_review", true)
        .eq("is_hidden", false);

    const [
        { count: teacherCount, error: teacherError },
        { count: sheetCountRaw, error: sheetError }
    ] = await Promise.all([teacherPromise, sheetPromise]);

    if (teacherError || sheetError) {
        console.error("Error counting pending records:", teacherError || sheetError);
        return Response.json({ ok: false, error: "Error en la base de datos" }, { status: 500 });
    }
    let sheetCount = sheetCountRaw ?? 0;

    return new Response(
        JSON.stringify({
            ok: true,
            teachers: teacherCount ?? 0,
            sheets: sheetCount ?? 0,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
    );
};
