export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';
export type TokenZone = 'yard' | 'track' | 'home_stretch' | 'finished';

export interface AnalyzedToken {
  id: string;
  color: LudoColor;
  zone: TokenZone;
  /**
   * Progress along this color's own path:
   * -1 = in starting yard
   * 0..50 = on shared 52-cell outer loop (0 = color's own safe start square)
   * 51..55 = inside colored home stretch
   * 56 = finished in center home triangle
   */
  progress: number;
  /**
   * Global shared outer track index 0..51 when zone === 'track', else -1
   */
  globalTrackIndex: number;
  onSafeSquare: boolean;
  xPercent: number;
  yPercent: number;
}

export interface AnalyzedPlayer {
  color: LudoColor;
  name: string;
  isUser: boolean;
  isActiveTurn: boolean;
  tokensInYard: number;
  tokensActive: number;
  tokensFinished: number;
}

export interface BoardAnalysisResult {
  isLudoNairaScreen: boolean;
  gamePhase: 'NOT_LUDO' | 'LOBBY_OR_MENU' | 'ACTIVE_MATCH' | 'GAME_OVER';
  boardRecognized: boolean;
  boardConfidence: number;
  userColor: LudoColor | 'unknown';
  activePlayer: LudoColor | 'unknown';
  isUserTurn: boolean;
  diceVisible: boolean;
  diceValue: number;
  players: AnalyzedPlayer[];
  tokens: AnalyzedToken[];
  winner: LudoColor | null;
  sceneSummary: string;
  uncertaintyReason: string | null;
}

export interface ScoredMove {
  tokenId: string;
  color: LudoColor;
  fromZone: TokenZone;
  fromProgress: number;
  toZone: TokenZone;
  toProgress: number;
  score: number;
  actionSummary: string;
  destinationSummary: string;
  shortExplanation: string;
  voiceInstruction: string;
  reasons: string[];
  highlightPercent: { x: number; y: number };
}

export interface StrategyEvaluation {
  hasRecommendation: boolean;
  recommendedMove: ScoredMove | null;
  alternatives: ScoredMove[];
  confidence: number;
  statusNote: string;
}

export const SAFE_GLOBAL_TRACK_INDICES = new Set<number>([0, 8, 13, 21, 26, 34, 39, 47]);

export const COLOR_START_GLOBAL_INDEX: Record<LudoColor, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

function toGlobalTrackIndex(color: LudoColor, progress: number): number {
  if (progress < 0 || progress > 50) return -1;
  return (COLOR_START_GLOBAL_INDEX[color] + progress) % 52;
}

function resolveZoneFromProgress(progress: number): TokenZone {
  if (progress < 0) return 'yard';
  if (progress <= 50) return 'track';
  if (progress <= 55) return 'home_stretch';
  return 'finished';
}

function circularTrackDistanceBehind(attackerGlobal: number, targetGlobal: number): number {
  const diff = (targetGlobal - attackerGlobal + 52) % 52;
  return diff;
}

export function evaluateBestLudoMove(analysis: BoardAnalysisResult): StrategyEvaluation {
  if (!analysis.isLudoNairaScreen || !analysis.boardRecognized) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: 'Waiting for recognized Ludo Naira board',
    };
  }

  if (analysis.gamePhase === 'GAME_OVER' || analysis.winner) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: analysis.winner ? `${analysis.winner.toUpperCase()} won the match` : 'Match completed',
    };
  }

  if (analysis.boardConfidence < 0.55) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: analysis.uncertaintyReason || 'Board visibility unclear; awaiting clearer frame',
    };
  }

  if (!analysis.isUserTurn) {
    const turnLabel =
      analysis.activePlayer !== 'unknown'
        ? `${capitalize(analysis.activePlayer)} opponent turn`
        : 'Waiting for opponent turn';
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: turnLabel,
    };
  }

  const dice = analysis.diceValue;
  if (!analysis.diceVisible || dice < 1 || dice > 6) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: 'Your turn detected — roll dice to calculate legal moves',
    };
  }

  const userColor =
    analysis.userColor !== 'unknown'
      ? analysis.userColor
      : analysis.activePlayer !== 'unknown'
        ? analysis.activePlayer
        : null;

  if (!userColor) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: 'Player color could not be verified yet',
    };
  }

  const userTokens = analysis.tokens.filter((t) => t.color === userColor && t.zone !== 'finished');
  const opponentTokens = analysis.tokens.filter(
    (t) => t.color !== userColor && t.zone === 'track'
  );

  // Deduplicate identical legal options only after scoring so UI highlights a real token
  const legalMoves: ScoredMove[] = [];

  for (const token of userTokens) {
    let nextProgress = -1;
    if (token.zone === 'yard' || token.progress < 0) {
      if (dice !== 6) continue;
      nextProgress = 0; // Enter on starting safe square
    } else {
      const candidate = token.progress + dice;
      if (candidate > 56) continue; // Overshoots finish triangle
      nextProgress = candidate;
    }

    const toZone = resolveZoneFromProgress(nextProgress);
    const currentGlobal =
      token.globalTrackIndex >= 0
        ? token.globalTrackIndex
        : toGlobalTrackIndex(userColor, token.progress);
    const destGlobal = toGlobalTrackIndex(userColor, nextProgress);
    const destIsSafe =
      toZone === 'home_stretch' ||
      toZone === 'finished' ||
      (destGlobal >= 0 && SAFE_GLOBAL_TRACK_INDICES.has(destGlobal));

    let score = 10;
    const reasons: string[] = [];

    // 1. Finishing a token exactly
    if (toZone === 'finished') {
      score += 120;
      reasons.push('Reaches Home finish');
    }

    // 2. Capturing an opponent token on an unsafe shared square
    let capturesOpponent: AnalyzedToken | undefined;
    if (toZone === 'track' && destGlobal >= 0 && !SAFE_GLOBAL_TRACK_INDICES.has(destGlobal)) {
      capturesOpponent = opponentTokens.find((opp) => {
        const oppGlobal =
          opp.globalTrackIndex >= 0
            ? opp.globalTrackIndex
            : toGlobalTrackIndex(opp.color, opp.progress);
        return oppGlobal === destGlobal;
      });
      if (capturesOpponent) {
        score += 110;
        reasons.push(`Captures ${capitalize(capturesOpponent.color)} token`);
      }
    }

    // 3. Deploying from starting yard on a 6
    if (token.zone === 'yard' && nextProgress === 0) {
      score += 75;
      reasons.push('Deploys token from yard onto safe start');
    }

    // 4. Entering home stretch
    if (token.zone === 'track' && toZone === 'home_stretch') {
      score += 70;
      reasons.push('Enters protected home stretch');
    }

    // 5. Landing on a safe star square
    if (toZone === 'track' && destIsSafe && token.zone !== 'yard') {
      score += 48;
      reasons.push('Lands on safe star square');
    }

    // 6. Threat analysis: is the token currently in danger 1..6 steps ahead of an opponent?
    if (token.zone === 'track' && currentGlobal >= 0 && !token.onSafeSquare) {
      const immediateThreats = opponentTokens.filter((opp) => {
        const oppGlobal =
          opp.globalTrackIndex >= 0
            ? opp.globalTrackIndex
            : toGlobalTrackIndex(opp.color, opp.progress);
        const dist = circularTrackDistanceBehind(oppGlobal, currentGlobal);
        return dist >= 1 && dist <= 6;
      });
      if (immediateThreats.length > 0) {
        score += 40;
        reasons.push('Escapes capture danger');
      }
    }

    // 7. Destination danger penalty if leaving a safe square into an exposed one
    if (toZone === 'track' && destGlobal >= 0 && !destIsSafe) {
      const destThreats = opponentTokens.filter((opp) => {
        const oppGlobal =
          opp.globalTrackIndex >= 0
            ? opp.globalTrackIndex
            : toGlobalTrackIndex(opp.color, opp.progress);
        const dist = circularTrackDistanceBehind(oppGlobal, destGlobal);
        return dist >= 1 && dist <= 6;
      });
      if (destThreats.length > 0) {
        score -= 22 * destThreats.length;
        reasons.push('Leaves token exposed behind opponent');
      }
      if (token.onSafeSquare) {
        score -= 10;
      }
    }

    // 8. Slight preference for advancing the furthest safe runner when no tactical capture exists
    if (nextProgress > 0) {
      score += Math.round(nextProgress * 0.35);
    }

    // 9. Bonus for stacking with an existing friendly token on a safe square
    const stackedAlly = userTokens.some(
      (ally) =>
        ally.id !== token.id &&
        ally.zone === 'track' &&
        ally.globalTrackIndex >= 0 &&
        ally.globalTrackIndex === destGlobal
    );
    if (stackedAlly) {
      score += 18;
      reasons.push('Pairs with friendly token');
    }

    const destinationSummary =
      token.zone === 'yard'
        ? `${capitalize(userColor)} safe start square`
        : toZone === 'finished'
          ? 'Center Home finish'
          : toZone === 'home_stretch'
            ? `${capitalize(userColor)} home column (step ${nextProgress - 50} of 5)`
            : capturesOpponent
              ? `Track square ${destGlobal + 1} (captures ${capitalize(capturesOpponent.color)})`
              : destIsSafe
                ? `Track square ${destGlobal + 1} (safe star square)`
                : `Track square ${destGlobal + 1}`;

    const actionSummary =
      token.zone === 'yard'
        ? `Bring ${token.id} out of yard`
        : toZone === 'finished'
          ? `Move ${token.id} into Home`
          : capturesOpponent
            ? `Move ${token.id} ${dice} steps to capture ${capitalize(capturesOpponent.color)}`
            : `Move ${token.id} ${dice} ${dice === 1 ? 'step' : 'steps'}`;

    const primaryReason = reasons[0] ?? 'Advances board position cleanly';
    const shortExplanation = `${actionSummary} (${primaryReason}).`;
    const spaceWord = numberWord(dice);
    const spaceUnit = dice === 1 ? 'space' : 'spaces';
    const voiceInstruction =
      token.zone === 'yard'
        ? `Bring your ${userColor} token ${token.id} out of your yard onto the start square.`
        : capturesOpponent
          ? `Move your ${userColor} token ${token.id} forward ${spaceWord} ${spaceUnit} to capture ${capturesOpponent.color}.`
          : toZone === 'finished'
            ? `Move your ${userColor} token ${token.id} forward ${spaceWord} ${spaceUnit} into Home.`
            : `Move your ${userColor} token ${token.id} forward ${spaceWord} ${spaceUnit}.`;

    legalMoves.push({
      tokenId: token.id,
      color: userColor,
      fromZone: token.zone,
      fromProgress: token.progress,
      toZone,
      toProgress: nextProgress,
      score,
      actionSummary,
      destinationSummary,
      shortExplanation,
      voiceInstruction,
      reasons,
      highlightPercent: {
        x: clampPercent(token.xPercent),
        y: clampPercent(token.yPercent),
      },
    });
  }

  if (legalMoves.length === 0) {
    return {
      hasRecommendation: false,
      recommendedMove: null,
      alternatives: [],
      confidence: analysis.boardConfidence,
      statusNote: `No legal moves available for roll ${dice}`,
    };
  }

  legalMoves.sort((a, b) => b.score - a.score);
  const [best, ...alternatives] = legalMoves;

  return {
    hasRecommendation: true,
    recommendedMove: best,
    alternatives: alternatives.slice(0, 3),
    confidence: Math.min(0.99, Math.max(0.55, analysis.boardConfidence)),
    statusNote: best.shortExplanation,
  };
}

function clampPercent(val: number): number {
  if (!Number.isFinite(val)) return 50;
  return Math.min(96, Math.max(4, Math.round(val * 10) / 10));
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function numberWord(n: number): string {
  const words: Record<number, string> = {
    1: 'one',
    2: 'two',
    3: 'three',
    4: 'four',
    5: 'five',
    6: 'six',
  };
  return words[n] ?? String(n);
}
