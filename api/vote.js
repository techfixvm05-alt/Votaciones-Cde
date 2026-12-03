import { createHmac } from "node:crypto";

const grades = ["1ro", "2do", "3ro", "4to", "5to", "6to", "7mo"];
const divisions = ["A", "B", "C", "D", "E", "F", "G"];
const validCourses = new Set(grades.flatMap((grade) => divisions.map((division) => `${grade} ${division}`)));
const defaultSheetsUrl = "https://script.google.com/macros/s/AKfycbzmHX8mPx3_yA4SezxDwzVhVCM_TJFvA3lzDT0D1SsJYXna_PgPtu-IY3tr3PSoQ_7hfA/exec";

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function clean(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, maxLength);
}

export default {
  async fetch(request) {
    if (request.method !== "POST") return json(405, { error: "Método no permitido." });

    const origin = request.headers.get("origin");
    if (origin) {
      try {
        if (new URL(origin).host !== new URL(request.url).host) {
          return json(403, { error: "Solicitud no permitida." });
        }
      } catch {
        return json(403, { error: "Solicitud no permitida." });
      }
    }

    const sheetUrl = process.env.SHEETS_WEB_APP_URL || defaultSheetsUrl;
    const secret = process.env.SHEETS_SYNC_SECRET;
    if (!sheetUrl || !secret || secret.length < 32) {
      return json(503, { error: "La planilla todavía no está conectada. Avisá a la persona responsable." });
    }

    let data;
    try {
      data = await request.json();
    } catch {
      return json(400, { error: "Revisá los datos e intentá de nuevo." });
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return json(400, { error: "Revisá los datos e intentá de nuevo." });
    }

    const firstName = clean(data.firstName, 80);
    const lastName = clean(data.lastName, 80);
    const course = clean(data.course, 16);
    const rawDni = typeof data.dni === "string" ? data.dni : "";
    const dni = rawDni.replace(/[.\s-]/g, "");
    const choice = data.choice;
    if (!firstName || !lastName || !validCourses.has(course) || !/^[0-9]{7,8}$/.test(dni) || !["amarilla", "morada"].includes(choice)) {
      return json(400, { error: "Completá todos los datos, revisá el DNI y elegí una lista." });
    }

    // The sheet receives a keyed hash, never the DNI itself.
    const dniToken = createHmac("sha256", secret).update(dni, "ascii").digest("hex");
    let upstream;
    try {
      upstream = await fetch(sheetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret,
          dniToken,
          firstName,
          lastName,
          course,
          choice,
        }),
        redirect: "follow",
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      return json(502, { error: "No se pudo conectar con la planilla. Tu voto no quedó confirmado; consultá antes de reenviar." });
    }

    let result;
    try {
      result = await upstream.json();
    } catch {
      return json(502, { error: "La planilla no confirmó la recepción. Consultá antes de reenviar." });
    }

    if (result?.ok === true) {
      return json(201, { message: "Tu voto quedó registrado. Gracias por participar." });
    }
    if (result?.code === "duplicate") {
      return json(409, { error: "Ya se registró un voto con ese DNI." });
    }
    if (result?.code === "busy") {
      return json(503, { error: "La planilla está ocupada por unos segundos. Esperá un momento y consultá a la persona responsable." });
    }
    return json(502, { error: "La planilla no pudo confirmar el voto. Consultá a la persona responsable." });
  },
};
