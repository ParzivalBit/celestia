// src/services/geminiService.ts
import { supabase } from "../lib/supabase";
import { AstrologyData, ChartMode } from "../types";

export interface ChatMessage {
  role: "user" | "model";
  text: string;
}

type AiChatResponse =
  | {
      sessionId?: string;
      reply?: string;
      premium?: boolean;
      usage?: any;
      rate?: any;

      // legacy compat
      ok?: boolean;
      text?: string;

      error?: string;
      details?: string;
      [k: string]: any;
    }
  | { error: string; details?: string; [k: string]: any };

async function geminiChatViaEdge(payload: Record<string, any>): Promise<string> {
  // IMPORTANT: if verify_jwt=true in config.toml, the edge function needs a valid user JWT
  const { data: sess, error: sessErr } = await supabase.auth.getSession();
  if (sessErr) throw new Error(sessErr.message);

  const accessToken = sess.session?.access_token;
  if (!accessToken) throw new Error("No access token (user not logged in / session missing)");

  const { data, error } = await supabase.functions.invoke("ai-chat", {
    body: payload,
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (error) throw new Error(error.message || "ai-chat invoke failed");

  const res = data as AiChatResponse;

  if (typeof (res as any)?.reply === "string" && (res as any).reply.length > 0) {
    return (res as any).reply;
  }

  if ((res as any)?.ok && typeof (res as any)?.text === "string") {
    return (res as any).text;
  }

  const msg = (res as any)?.error || "Unknown ai-chat error";
  const details = (res as any)?.details ? `: ${(res as any).details}` : "";
  throw new Error(msg + details);
}

export const chatWithAstrologer = async (
  currentMessage: string,
  history: ChatMessage[],
  data: AstrologyData,
  mode: ChartMode,
  userName?: string,
  secondaryData?: AstrologyData | null,
  partnerName?: string,
  partnerId?: string | null // ✅ PASS THE REAL partnerId HERE
): Promise<string> => {
  return geminiChatViaEdge({
    message: currentMessage,

    // ✅ names expected by ai-chat
    astrologyData: data,
    secondaryData: secondaryData ?? null,

    chartMode: mode,
    tabName: mode,

    // ✅ REAL partner id for synastry sessions (or null)
    partnerId: mode === "synastry" ? partnerId ?? null : null,

    // optional: backend already loads history from DB; keep if you want
    history,

    userName: userName ?? null,
    partnerName: partnerName ?? null,
  });
};

export const getSymbolicReasoning = async (textToExplain: string): Promise<string> => {
  // ✅ use correct field names: astrologyData + chartMode
  return geminiChatViaEdge({
    op: "explain",
    message:
      "Explain the astrological symbolic reasoning behind the following answer. Be structured and concise.\n\nANSWER:\n" +
      textToExplain,
    history: [],
    astrologyData: {
      timestamp: Date.now(),
      location: { latitude: 0, longitude: 0 },
      planets: [],
      aspects: [],
    },
    chartMode: "daily",
    tabName: "daily",
    partnerId: null,
    secondaryData: null,
  });
};