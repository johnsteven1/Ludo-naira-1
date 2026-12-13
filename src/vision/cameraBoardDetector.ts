export type LudoColorSignature = 'red' | 'green' | 'yellow' | 'blue';

export interface CameraCvMetrics {
  brightness: number;
  sharpness: number;
  contrast: number;
  boardVisibilityScore: number;
  boardSufficientlyVisible: boolean;
  detectedColors: LudoColorSignature[];
  diffRatio: number;
  guidanceHint: string;
}

const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 120;

export class CameraBoardDetector {
  private sampleCanvas: HTMLCanvasElement | null = null;
  private sampleCtx: CanvasRenderingContext2D | null = null;
  private prevLuma: Uint8Array | null = null;

  public reset(): void {
    this.prevLuma = null;
  }

  public analyzeVideoFrame(video: HTMLVideoElement): CameraCvMetrics {
    if (!this.sampleCanvas) {
      this.sampleCanvas = document.createElement('canvas');
      this.sampleCanvas.width = SAMPLE_WIDTH;
      this.sampleCanvas.height = SAMPLE_HEIGHT;
      this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
    }

    if (!this.sampleCtx || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return {
        brightness: 0,
        sharpness: 0,
        contrast: 0,
        boardVisibilityScore: 0,
        boardSufficientlyVisible: false,
        detectedColors: [],
        diffRatio: 1,
        guidanceHint: 'Waiting for camera video frames...',
      };
    }

    this.sampleCtx.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const imageData = this.sampleCtx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    return this.analyzeImageData(imageData);
  }

  public analyzeImageData(imageData: ImageData): CameraCvMetrics {
    const { data, width, height } = imageData;
    const totalPixels = width * height;
    const currLuma = new Uint8Array(totalPixels);

    let sumLuma = 0;
    let sumSqLuma = 0;
    let edgeSum = 0;
    let edgeCount = 0;
    let strongEdgeHits = 0;
    let diffSum = 0;

    let redHits = 0;
    let greenHits = 0;
    let yellowHits = 0;
    let blueHits = 0;
    let brightPixels = 0;
    let roiPixels = 0;

    const roiMinX = Math.floor(width * 0.1);
    const roiMaxX = Math.ceil(width * 0.9);
    const roiMinY = Math.floor(height * 0.08);
    const roiMaxY = Math.ceil(height * 0.92);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        const p = idx * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];

        const luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        currLuma[idx] = luma;
        sumLuma += luma;
        sumSqLuma += luma * luma;

        if (this.prevLuma && this.prevLuma.length === totalPixels) {
          diffSum += Math.abs(luma - this.prevLuma[idx]);
        }

        if (x > 0 && y > 0) {
          const dx = Math.abs(luma - currLuma[idx - 1]);
          const dy = Math.abs(luma - currLuma[idx - width]);
          edgeSum += dx + dy;
          edgeCount += 2;
          if (dx >= 15 || dy >= 15) {
            strongEdgeHits += 1;
          }
        }

        if (x >= roiMinX && x <= roiMaxX && y >= roiMinY && y <= roiMaxY) {
          roiPixels += 1;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const delta = maxC - minC;

          if (luma > 185 && delta < 42) {
            brightPixels += 1;
          }

          if (maxC > 75 && delta > 35) {
            const saturation = delta / maxC;
            if (saturation > 0.32) {
              let hue = 0;
              if (maxC === r) {
                hue = ((g - b) / delta) % 6;
              } else if (maxC === g) {
                hue = (b - r) / delta + 2;
              } else {
                hue = (r - g) / delta + 4;
              }
              hue *= 60;
              if (hue < 0) hue += 360;

              if (hue >= 340 || hue <= 22) {
                redHits += 1;
              } else if (hue >= 38 && hue <= 72) {
                yellowHits += 1;
              } else if (hue >= 85 && hue <= 165) {
                greenHits += 1;
              } else if (hue >= 190 && hue <= 255) {
                blueHits += 1;
              }
            }
          }
        }
      }
    }

    const brightness = sumLuma / totalPixels;
    const variance = Math.max(0, sumSqLuma / totalPixels - brightness * brightness);
    const contrast = Math.sqrt(variance);
    const meanEdge = edgeCount > 0 ? edgeSum / edgeCount : 0;
    const strongEdgeDensity = (strongEdgeHits / totalPixels) * 100;
    const sharpness = Number((meanEdge + strongEdgeDensity * 0.8).toFixed(1));
    const diffRatio =
      this.prevLuma && this.prevLuma.length === totalPixels
        ? diffSum / (totalPixels * 255)
        : 1;

    const minColorHits = Math.max(8, Math.round(roiPixels * 0.004));
    const detectedColors: LudoColorSignature[] = [];
    if (redHits >= minColorHits) detectedColors.push('red');
    if (greenHits >= minColorHits) detectedColors.push('green');
    if (yellowHits >= minColorHits) detectedColors.push('yellow');
    if (blueHits >= minColorHits) detectedColors.push('blue');

    const brightRatio = roiPixels > 0 ? brightPixels / roiPixels : 0;

    // Score board visibility from 0..1 based on 4-color signatures, contrast, lighting & focus
    const colorScore = Math.min(1, detectedColors.length / 4) * 0.55;
    const sharpnessScore = Math.min(1, sharpness / 10) * 0.2;
    const contrastScore = Math.min(1, contrast / 45) * 0.15;
    const boardSurfaceScore = Math.min(1, brightRatio / 0.12) * 0.1;
    const lightingPenalty = brightness < 24 || brightness > 246 ? 0.35 : 0;
    const boardVisibilityScore = Math.max(
      0,
      Math.min(1, colorScore + sharpnessScore + contrastScore + boardSurfaceScore - lightingPenalty)
    );

    const hasSharpStructure = sharpness >= 2.2 || (strongEdgeHits >= 40 && contrast >= 20);
    const boardSufficientlyVisible =
      brightness >= 22 &&
      brightness <= 246 &&
      hasSharpStructure &&
      contrast >= 14 &&
      (detectedColors.length >= 2 || boardVisibilityScore >= 0.32);

    let guidanceHint = 'Board colors and contrast look good — analyzing live frames.';
    if (brightness < 22) {
      guidanceHint = 'Image is too dark. Move to a brighter area or raise the game screen brightness.';
    } else if (brightness > 246) {
      guidanceHint = 'Strong glare detected. Tilt the camera slightly to reduce screen reflections.';
    } else if (!hasSharpStructure) {
      guidanceHint = 'Camera image is soft or moving. Hold steady so the board and dice stay sharp.';
    } else if (detectedColors.length < 2) {
      guidanceHint =
        'Point your rear camera squarely at the Ludo Naira board so all 4 player colors are inside the frame.';
    }

    return {
      brightness: Math.round(brightness),
      sharpness: Number(sharpness.toFixed(1)),
      contrast: Math.round(contrast),
      boardVisibilityScore: Number(boardVisibilityScore.toFixed(2)),
      boardSufficientlyVisible,
      detectedColors,
      diffRatio: Number(diffRatio.toFixed(4)),
      guidanceHint,
    };
  }

  public commitTransmittedSample(imageData?: ImageData): void {
    if (!imageData && this.sampleCtx) {
      imageData = this.sampleCtx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    }
    if (!imageData) return;
    const { data, width, height } = imageData;
    const totalPixels = width * height;
    const next = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      const p = i * 4;
      next[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
    }
    this.prevLuma = next;
  }
}
