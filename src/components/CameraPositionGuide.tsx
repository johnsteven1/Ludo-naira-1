import React from 'react';
import { CheckCircle2, SunMedium } from 'lucide-react';

interface CameraPositionGuideProps {
  compact?: boolean;
}

export function CameraPositionGuide({ compact = false }: CameraPositionGuideProps) {
  return (
    <div
      className={`glass-subtle rounded-2xl border border-emerald-500/20 ${
        compact ? 'p-4' : 'p-5 sm:p-6'
      }`}
    >
      <div className="flex flex-col md:flex-row items-center gap-5">
        {/* Visual Angle & Framing Diagram */}
        <div className="shrink-0 w-full md:w-56 bg-[#06090E] border border-white/[0.08] rounded-xl p-3">
          <svg
            viewBox="0 0 220 145"
            className="w-full h-auto"
            role="img"
            aria-label="Visual guide showing rear camera positioned squarely above a screen displaying the Ludo board"
          >
            {/* Ambient light arc */}
            <path
              d="M35 22 Q110 4 185 22"
              fill="none"
              stroke="rgba(16,185,129,0.28)"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />

            {/* Top Phone (Rear Camera) */}
            <rect
              x="76"
              y="14"
              width="68"
              height="24"
              rx="6"
              fill="#111924"
              stroke="#10B981"
              strokeWidth="1.5"
            />
            <circle cx="90" cy="26" r="4" fill="#10B981" />
            <circle cx="90" cy="26" r="1.5" fill="#070A0F" />
            <text
              x="118"
              y="29"
              textAnchor="middle"
              fill="#E2E8F0"
              fontSize="7.5"
              fontFamily="sans-serif"
              fontWeight="600"
            >
              Rear Cam
            </text>

            {/* Camera FOV Cone */}
            <polygon
              points="90,38 42,84 178,84"
              fill="rgba(16,185,129,0.10)"
              stroke="rgba(16,185,129,0.45)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            {/* Perpendicular Angle Indicator */}
            <line
              x1="110"
              y1="40"
              x2="110"
              y2="82"
              stroke="rgba(59,130,246,0.65)"
              strokeWidth="1.2"
              strokeDasharray="2 2"
            />
            <text
              x="128"
              y="62"
              fill="#93C5FD"
              fontSize="7"
              fontFamily="monospace"
            >
              90° · 30cm
            </text>

            {/* Target Device Screen displaying 4-Quadrant Ludo Board */}
            <rect
              x="36"
              y="84"
              width="148"
              height="52"
              rx="7"
              fill="#0B111A"
              stroke="#64748B"
              strokeWidth="1.5"
            />
            {/* Ludo Board Inside Target Screen */}
            <rect x="85" y="90" width="50" height="40" rx="3" fill="#F8FAFC" />
            {/* 4 Color Quadrants */}
            <rect x="87" y="92" width="18" height="15" rx="1.5" fill="#EF4444" />
            <rect x="115" y="92" width="18" height="15" rx="1.5" fill="#22C55E" />
            <rect x="87" y="113" width="18" height="15" rx="1.5" fill="#3B82F6" />
            <rect x="115" y="113" width="18" height="15" rx="1.5" fill="#EAB308" />
            {/* Center Home */}
            <polygon points="105,107 115,107 110,113" fill="#22C55E" />
            <polygon points="105,107 105,113 110,110" fill="#EF4444" />
            <polygon points="115,107 115,113 110,110" fill="#EAB308" />
            <polygon points="105,113 115,113 110,110" fill="#3B82F6" />
          </svg>
        </div>

        {/* Camera Positioning Instructions */}
        <div className="flex-1 text-left space-y-2.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
            <SunMedium className="w-4 h-4" />
            <span>Camera Positioning Guide</span>
          </div>

          <p className="text-sm font-medium text-white leading-relaxed">
            Point your rear camera at the screen displaying Ludo Naira. Make sure the entire game board is visible and well lit.
          </p>

          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs text-slate-300">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>Keep all 4 color corners &amp; dice inside the frame</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>Hold camera steady ~30 cm away at a square angle</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>Avoid overhead glare or harsh reflections on the screen</span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>No video is recorded or stored on disk</span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
