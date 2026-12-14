import { genkit } from 'genkit';
import { googleAI } from '@genkit-ai/google-genai';

/**
 * Genkit Developer Instance
 *
 * Used only by the local developer UI (`npm run genkit:dev`). The application itself answers SAR
 * requests from the heuristic planner (`/api/search-areas`), which is labelled as a simulation.
 * Set `GENKIT_MODEL` to experiment with another model in the developer UI.
 */
export const ai = genkit({
  plugins: [googleAI()],
  model: process.env.GENKIT_MODEL ?? 'googleai/gemini-2.5-flash',
});

export default ai;
