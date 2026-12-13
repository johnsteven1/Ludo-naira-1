import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { BoardAnalysisResult, LudoColor, TokenZone } from '../strategy/ludoEngine.ts';

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

const ANALYSIS_PROMPT = `You are a high-precision Ludo Naira computer-vision board analyzer.
Inspect the provided mobile screen frame carefully and honestly.

Rules:
1. Set "isLudoNairaScreen" to true ONLY if the Ludo Naira mobile game (lobby, match, or result screen) is genuinely visible in the image. Otherwise set it to false and gamePhase to "NOT_LUDO".
2. Set "boardRecognized" to true ONLY when a 4-quadrant Ludo game board with tracks/tokens is clearly visible.
3. Identify player colors ("red", "green", "yellow", "blue"), whose turn it currently is ("activePlayer"), whether it is the local user's turn ("isUserTurn" — usually the bottom-left / highlighted active player with an interactive dice glow or "Your turn" cue), and the visible dice roll ("diceValue" 1-6 when settled, 0 if rolling/hidden).
4. For every visible token on the board, report:
   - "id": e.g., R1, R2, G1, B1, Y1
   - "color": red | green | yellow | blue
   - "zone": yard | track | home_stretch | finished
   - "progress": integer (-1 for yard, 0..50 along that color's shared outer track starting at 0 on their own start square, 51..55 in home stretch, 56 if finished)
   - "globalTrackIndex": integer 0..51 on the shared outer ring (using Red start = 0, Green start = 13, Yellow start = 26, Blue start = 39), or -1 if not on main outer ring
   - "onSafeSquare": true if on a starred/starting safe square or home stretch
   - "xPercent" and "yPercent": horizontal and vertical percentage position (0-100) of the token inside this screenshot so the dashboard can draw a blue highlight box over it.
5. Never invent tokens or dice numbers that cannot be read clearly; lower "boardConfidence" (< 0.55) and explain in "uncertaintyReason".`;

export async function analyzeLudoScreenFrame(
  jpegBuffer: Buffer
): Promise<BoardAnalysisResult> {
  const ai = getGeminiClient();
  const base64Jpeg = jpegBuffer.toString('base64');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: base64Jpeg,
          },
        },
        {
          text: ANALYSIS_PROMPT,
        },
      ],
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          isLudoNairaScreen: { type: Type.BOOLEAN },
          gamePhase: {
            type: Type.STRING,
            enum: ['NOT_LUDO', 'LOBBY_OR_MENU', 'ACTIVE_MATCH', 'GAME_OVER'],
          },
          boardRecognized: { type: Type.BOOLEAN },
          boardConfidence: { type: Type.NUMBER },
          userColor: {
            type: Type.STRING,
            enum: ['red', 'green', 'yellow', 'blue', 'unknown'],
          },
          activePlayer: {
            type: Type.STRING,
            enum: ['red', 'green', 'yellow', 'blue', 'unknown'],
          },
          isUserTurn: { type: Type.BOOLEAN },
          diceVisible: { type: Type.BOOLEAN },
          diceValue: { type: Type.INTEGER },
          winner: {
            type: Type.STRING,
            enum: ['red', 'green', 'yellow', 'blue', 'none'],
          },
          sceneSummary: { type: Type.STRING },
          uncertaintyReason: { type: Type.STRING },
          players: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                color: { type: Type.STRING, enum: ['red', 'green', 'yellow', 'blue'] },
                name: { type: Type.STRING },
                isUser: { type: Type.BOOLEAN },
                isActiveTurn: { type: Type.BOOLEAN },
                tokensInYard: { type: Type.INTEGER },
                tokensActive: { type: Type.INTEGER },
                tokensFinished: { type: Type.INTEGER },
              },
              required: [
                'color',
                'name',
                'isUser',
                'isActiveTurn',
                'tokensInYard',
                'tokensActive',
                'tokensFinished',
              ],
            },
          },
          tokens: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                color: { type: Type.STRING, enum: ['red', 'green', 'yellow', 'blue'] },
                zone: {
                  type: Type.STRING,
                  enum: ['yard', 'track', 'home_stretch', 'finished'],
                },
                progress: { type: Type.INTEGER },
                globalTrackIndex: { type: Type.INTEGER },
                onSafeSquare: { type: Type.BOOLEAN },
                xPercent: { type: Type.NUMBER },
                yPercent: { type: Type.NUMBER },
              },
              required: [
                'id',
                'color',
                'zone',
                'progress',
                'globalTrackIndex',
                'onSafeSquare',
                'xPercent',
                'yPercent',
              ],
            },
          },
        },
        required: [
          'isLudoNairaScreen',
          'gamePhase',
          'boardRecognized',
          'boardConfidence',
          'userColor',
          'activePlayer',
          'isUserTurn',
          'diceVisible',
          'diceValue',
          'players',
          'tokens',
          'sceneSummary',
        ],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty vision response.');
  }

  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const winnerRaw = parsed.winner;
  const winner: LudoColor | null =
    winnerRaw === 'red' ||
    winnerRaw === 'green' ||
    winnerRaw === 'yellow' ||
    winnerRaw === 'blue'
      ? winnerRaw
      : null;

  return {
    isLudoNairaScreen: Boolean(parsed.isLudoNairaScreen),
    gamePhase:
      parsed.gamePhase === 'LOBBY_OR_MENU' ||
      parsed.gamePhase === 'ACTIVE_MATCH' ||
      parsed.gamePhase === 'GAME_OVER'
        ? parsed.gamePhase
        : 'NOT_LUDO',
    boardRecognized: Boolean(parsed.boardRecognized),
    boardConfidence:
      typeof parsed.boardConfidence === 'number'
        ? Math.min(1, Math.max(0, parsed.boardConfidence))
        : 0,
    userColor: sanitizeColorOrUnknown(parsed.userColor),
    activePlayer: sanitizeColorOrUnknown(parsed.activePlayer),
    isUserTurn: Boolean(parsed.isUserTurn),
    diceVisible: Boolean(parsed.diceVisible),
    diceValue: typeof parsed.diceValue === 'number' ? parsed.diceValue : 0,
    winner,
    sceneSummary:
      typeof parsed.sceneSummary === 'string'
        ? parsed.sceneSummary
        : 'Screen frame analyzed',
    uncertaintyReason:
      typeof parsed.uncertaintyReason === 'string' && parsed.uncertaintyReason.length > 0
        ? parsed.uncertaintyReason
        : null,
    players: Array.isArray(parsed.players)
      ? parsed.players.map((p: Record<string, unknown>) => ({
          color: sanitizeColor(p.color),
          name: typeof p.name === 'string' ? p.name : String(p.color),
          isUser: Boolean(p.isUser),
          isActiveTurn: Boolean(p.isActiveTurn),
          tokensInYard: Number(p.tokensInYard) || 0,
          tokensActive: Number(p.tokensActive) || 0,
          tokensFinished: Number(p.tokensFinished) || 0,
        }))
      : [],
    tokens: Array.isArray(parsed.tokens)
      ? parsed.tokens.map((t: Record<string, unknown>) => ({
          id: typeof t.id === 'string' ? t.id : 'T1',
          color: sanitizeColor(t.color),
          zone: sanitizeZone(t.zone),
          progress: typeof t.progress === 'number' ? t.progress : -1,
          globalTrackIndex: typeof t.globalTrackIndex === 'number' ? t.globalTrackIndex : -1,
          onSafeSquare: Boolean(t.onSafeSquare),
          xPercent: typeof t.xPercent === 'number' ? t.xPercent : 50,
          yPercent: typeof t.yPercent === 'number' ? t.yPercent : 50,
        }))
      : [],
  };
}

function sanitizeColor(value: unknown): LudoColor {
  if (value === 'green' || value === 'yellow' || value === 'blue') return value;
  return 'red';
}

function sanitizeColorOrUnknown(value: unknown): LudoColor | 'unknown' {
  if (value === 'red' || value === 'green' || value === 'yellow' || value === 'blue') {
    return value;
  }
  return 'unknown';
}

function sanitizeZone(value: unknown): TokenZone {
  if (value === 'track' || value === 'home_stretch' || value === 'finished') return value;
  return 'yard';
}
