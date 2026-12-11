/**
 * aiProxyClient.ts — Client IA unique via le relais Cloud Run `POST /api/ai/generate`
 * (Firebase ID Token + Spend Guard server-side). Aucune clé Gemini côté navigateur et
 * zéro appel de route question héritée.
 */
import { obtenirJetonFirebaseId } from './firebaseClient';

interface TourHistoriqueAi {
  role: 'user' | 'assistant';
  texte: string;
}

export interface ReponseGenerationAi {
  ok: boolean;
  reponse?: string;
  llmUtilise?: boolean;
  modele?: string;
  sources?: Array<{ nom: string; lien: string; fileId?: string; chemin?: string }>;
  visuel?: null;
  erreur?: string;
}

export interface ParametresGenerationAi {
  question: string;
  historique?: TourHistoriqueAi[];
  contexteMetadata?: string;
  model?: string;
  tokenProvider?: () => Promise<string | null>;
}

const SYSTEM_INSTRUCTION_ADR0007 =
  'Tu es l’assistant DriveAI (ADR-0007). Tu réponds en français concis uniquement à partir des métadonnées structurées fournies (jamais de texte brut ni d’extraction de documents). Respecte la lecture seule des sanctuaires (04 · Immigration, Observatoire IA, Anna).';

export async function genererViaProxyAi({
  question,
  historique = [],
  contexteMetadata = '',
  model = 'gemini-2.5-flash',
  tokenProvider = obtenirJetonFirebaseId,
}: ParametresGenerationAi): Promise<ReponseGenerationAi> {
  const q = String(question ?? '').trim();
  if (!q) throw new Error('question requise');

  const idToken = await tokenProvider();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (idToken) headers.authorization = `Bearer ${idToken}`;

  const contents = [
    ...historique.slice(-6).map((t) => ({
      role: t.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(t.texte ?? '').slice(0, 600) }],
    })),
    {
      role: 'user',
      parts: [{ text: contexteMetadata ? `${q}\n\nMétadonnées:\n${contexteMetadata.slice(0, 4000)}` : q }],
    },
  ];

  const rep = await fetch('/api/ai/generate', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      appId: 'driveai',
      model,
      systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION_ADR0007 }] },
      contents,
    }),
  });

  const corps = (await rep.json().catch(() => ({}))) as {
    ok?: boolean;
    model?: string;
    error?: { message?: string };
    response?: {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
  };

  if (!rep.ok || !corps.ok) {
    throw new Error(corps.error?.message || `Relais IA HTTP ${rep.status}`);
  }

  const texte = corps.response?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? '')
    .join('')
    .trim();

  return {
    ok: true,
    reponse: texte || 'Aucune réponse générée.',
    llmUtilise: true,
    modele: corps.model ?? model,
    visuel: null,
    sources: [],
  };
}
