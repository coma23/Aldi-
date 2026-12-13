import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

// Reads a photo of a Topps/Panini card and returns the fields of the
// "Mis Cartas" form (public/cartas). Needs ANTHROPIC_API_KEY and CARTAS_PIN
// in the environment; the PIN keeps strangers from spending API credits.

export const maxDuration = 60;

const MAX_IMAGE_CHARS = 3_000_000; // ~2.2 MB of base64 per image
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const CardSchema = z.object({
  sport: z.enum(["futbol", "baloncesto"]),
  player: z.string().describe("Player name as printed on the card"),
  team: z.string().describe("Team on the card, empty if unknown"),
  brand: z.enum(["Topps", "Panini", "Upper Deck", "Futera", "Leaf", "Otra"]),
  set: z.string().describe("Product / set name without the brand, e.g. Prizm, Chrome, Select, Donruss Optic"),
  season: z.string().describe("Season like 2023-24 for football/NBA products, or a single year; empty if unknown"),
  number: z.string().describe("Card number printed on the card, without #; empty if not visible"),
  parallel: z.string().describe("Parallel / color / refractor name (e.g. Silver, Gold Refractor); 'Base' if it is a base card; empty if unsure"),
  flags: z.object({
    rc: z.boolean().describe("Rookie card logo or 'Rookie' marking"),
    auto: z.boolean().describe("Has an autograph (on-card or sticker)"),
    patch: z.boolean().describe("Has a jersey patch or memorabilia piece"),
    insert: z.boolean().describe("Is an insert, not part of the base set"),
    sp: z.boolean().describe("Short print / SSP / case hit"),
    oneOfOne: z.boolean().describe("Numbered 1/1"),
  }),
  serialNo: z.string().describe("Copy number if serial-numbered (the 23 in 23/99); empty otherwise"),
  serialOf: z.string().describe("Print run if serial-numbered (the 99 in 23/99); empty otherwise"),
  grader: z.enum(["", "PSA", "BGS", "SGC", "CGC", "Otra"]).describe("Grading company if the card is in a graded slab"),
  grade: z.string().describe("Grade on the slab label, e.g. 10 or 9.5; empty if not graded"),
  confidence: z.enum(["alta", "media", "baja"]).describe("How sure you are about player, set and season overall"),
  observations: z.string().describe("One short sentence in Spanish with anything the user should double-check; empty if nothing"),
});

const SYSTEM = `You identify sports trading cards (Topps, Panini, Upper Deck, Futera, Leaf) of football (soccer) and basketball from photos.
Read everything printed on the card and any grading slab label: player name, team, brand logo, product name, card number, copyright year, rookie (RC) logo, serial numbering, autograph, patch.
Use your knowledge of card products to name the set and parallel when the design makes it clear, but never invent: if a field is not visible or you are unsure, leave it empty and lower the confidence.
For football club products the season usually looks like 2023-24; national-team or tournament products often use a single year.
Write observations in Spanish.`;

function parseDataUrl(value: unknown): { type: ImageType; data: string } | null {
  if (typeof value !== "string" || value.length > MAX_IMAGE_CHARS) return null;
  const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match || !IMAGE_TYPES.includes(match[1] as ImageType)) return null;
  return { type: match[1] as ImageType, data: match[2] };
}

export async function POST(request: Request) {
  const pin = process.env.CARTAS_PIN;
  if (!pin || !process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "El reconocimiento no está configurado en el servidor (faltan ANTHROPIC_API_KEY o CARTAS_PIN)." },
      { status: 503 },
    );
  }
  if (request.headers.get("x-cartas-pin") !== pin) {
    return NextResponse.json({ error: "PIN incorrecto. Revísalo en Ajustes." }, { status: 401 });
  }

  let body: { front?: unknown; back?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Petición inválida." }, { status: 400 });
  }
  const front = parseDataUrl(body.front);
  const back = body.back ? parseDataUrl(body.back) : null;
  if (!front) {
    return NextResponse.json({ error: "Falta la foto frontal o el formato no es válido." }, { status: 400 });
  }

  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: "text", text: "Front of the card:" },
    { type: "image", source: { type: "base64", media_type: front.type, data: front.data } },
  ];
  if (back) {
    content.push(
      { type: "text", text: "Back of the card:" },
      { type: "image", source: { type: "base64", media_type: back.type, data: back.data } },
    );
  }
  content.push({ type: "text", text: "Identify this card and fill in every field." });

  const client = new Anthropic();
  try {
    const response = await client.beta.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(CardSchema) },
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });

    if (response.stop_reason === "refusal") {
      return NextResponse.json({ error: "No se pudo analizar esta imagen." }, { status: 422 });
    }
    if (!response.parsed_output) {
      return NextResponse.json({ error: "No se pudo leer la carta. Prueba con una foto más nítida." }, { status: 422 });
    }
    return NextResponse.json({ card: response.parsed_output });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("Anthropic auth error", error.message);
      return NextResponse.json({ error: "La clave de la API no es válida." }, { status: 502 });
    }
    if (error instanceof Anthropic.RateLimitError) {
      return NextResponse.json({ error: "Demasiadas peticiones. Espera un momento." }, { status: 429 });
    }
    if (error instanceof Anthropic.APIError) {
      console.error(`Anthropic API error ${error.status}`, error.message);
      return NextResponse.json({ error: "Error del servicio de reconocimiento." }, { status: 502 });
    }
    console.error("Card recognition failed", error);
    return NextResponse.json({ error: "Error inesperado." }, { status: 500 });
  }
}
