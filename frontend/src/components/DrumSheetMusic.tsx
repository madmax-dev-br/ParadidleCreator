import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  Moon,
  Palette,
  Plus,
  Printer,
  Sun,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CanonicalDrumId, DifficultyName, DrumHit, SongMetadata } from '../types/paradiddle';
import {
  buildDrumMusicXml,
  buildDrumSheet,
  DRUM_STAFF_SPEC,
  DrumStaffSpec,
  LEGEND_ORDER,
  SheetBeat,
  SheetChordSlot,
  SheetMeasure,
  SheetNoteItem,
  staffPosToInstrument,
} from '../utils/drumNotation';

interface DrumSheetMusicProps {
  events: DrumHit[];
  metadata: SongMetadata;
  difficulty: DifficultyName;
  currentTimeRef: React.MutableRefObject<number>;
  isPlaying: boolean;
  /** 'editor' = horizontal scrolling editable staff inside Studio; 'sheet' = multi-row score inside Song Details */
  variant: 'editor' | 'sheet';
  /** When embedded inside a tabbed card container, fills height cleanly without duplicate outer borders */
  embedded?: boolean;
  onSeek: (time: number) => void;
  /** Optional left-side toolbar switcher (e.g. Sequenciador | Partitura in Studio) */
  toolbarPrefix?: React.ReactNode;
  /** Optional interactive editing callbacks (enabled in Studio Editor) */
  selectedNoteId?: string | null;
  onSelectNote?: (id: string | null) => void;
  onAddNote?: (time: number, instrument: CanonicalDrumId, velocity?: number) => void;
  onDeleteNote?: (id: string) => void;
  onUpdateNote?: (id: string, patch: Partial<DrumHit>) => void;
  onPreviewHit?: (instrument: CanonicalDrumId, velocity: number) => void;
}

const LINE_SPACING = 9;
const HALF_STEP = LINE_SPACING / 2;
const STAFF_TOP = 38;
const SYSTEM_HEIGHT = 114;
const CLEF_WIDTH = 56;
const BEAT_PAD_LEFT = 14;
const BEAT_PAD_RIGHT = 10;

const QUICK_ADD_DRUMS: CanonicalDrumId[] = [
  'kick',
  'snare',
  'hihat',
  'hihat_open',
  'tom1',
  'tom2',
  'floortom',
  'crash15',
  'ride17',
];

function posToY(staffPos: number): number {
  return STAFF_TOP + staffPos * HALF_STEP;
}

function slotToMeasureX(slot: number, measureX: number, measureWidth: number): number {
  const usable = measureWidth - BEAT_PAD_LEFT - BEAT_PAD_RIGHT;
  return measureX + BEAT_PAD_LEFT + ((slot + 0.5) / 16) * usable;
}

interface PaletteColors {
  bg: string;
  staffLine: string;
  barLine: string;
  ink: string;
  muted: string;
  measureNum: string;
  rest: string;
  accentBg: string;
}

const DARK_PALETTE: PaletteColors = {
  bg: '#0b0b0e',
  staffLine: 'rgba(255,255,255,0.22)',
  barLine: 'rgba(255,255,255,0.38)',
  ink: '#f4f4f5',
  muted: '#a1a1aa',
  measureNum: '#71717a',
  rest: '#71717a',
  accentBg: 'rgba(255, 77, 46, 0.14)',
};

const PAPER_PALETTE: PaletteColors = {
  bg: '#fafaf7',
  staffLine: 'rgba(24,24,27,0.34)',
  barLine: 'rgba(24,24,27,0.62)',
  ink: '#18181b',
  muted: '#52525b',
  measureNum: '#71717a',
  rest: '#52525b',
  accentBg: 'rgba(255, 77, 46, 0.12)',
};

function renderNotehead(
  x: number,
  y: number,
  note: SheetNoteItem,
  color: string,
  palette: PaletteColors,
  isSelected: boolean,
) {
  const nh = note.spec.notehead;
  const strokeColor = isSelected ? '#ff4d2e' : color;
  const fillColor = isSelected ? '#ff4d2e' : color;

  return (
    <g key={note.id} className="cursor-pointer">
      {/* Ledger line above staff for crashes */}
      {note.spec.ledgerAbove && (
        <line
          x1={x - 7.5}
          y1={posToY(-2)}
          x2={x + 7.5}
          y2={posToY(-2)}
          stroke={palette.staffLine}
          strokeWidth={1.2}
        />
      )}

      {/* Selection halo */}
      {isSelected && (
        <circle
          cx={x}
          cy={y}
          r={8.5}
          fill="rgba(255,77,46,0.22)"
          stroke="#ff4d2e"
          strokeWidth={1.3}
        />
      )}

      {nh === 'normal' && (
        <>
          <ellipse
            cx={x}
            cy={y}
            rx={4.5}
            ry={3.2}
            fill={fillColor}
            transform={`rotate(-18 ${x} ${y})`}
          />
          {note.isGhost && (
            <>
              <text
                x={x - 7.6}
                y={y + 3.2}
                fontSize={10}
                fill={palette.muted}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
              >
                (
              </text>
              <text
                x={x + 4.8}
                y={y + 3.2}
                fontSize={10}
                fill={palette.muted}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
              >
                )
              </text>
            </>
          )}
        </>
      )}

      {(nh === 'x' || nh === 'x-open' || nh === 'x-circle') && (
        <>
          <line
            x1={x - 3.8}
            y1={y - 3.4}
            x2={x + 3.8}
            y2={y + 3.4}
            stroke={strokeColor}
            strokeWidth={1.65}
            strokeLinecap="round"
          />
          <line
            x1={x + 3.8}
            y1={y - 3.4}
            x2={x - 3.8}
            y2={y + 3.4}
            stroke={strokeColor}
            strokeWidth={1.65}
            strokeLinecap="round"
          />
          {nh === 'x-circle' && (
            <circle
              cx={x}
              cy={y}
              r={5.8}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.2}
            />
          )}
          {nh === 'x-open' && (
            <circle
              cx={x}
              cy={y - 9.5}
              r={2.7}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.25}
            />
          )}
        </>
      )}

      {nh === 'diamond' && (
        <polygon
          points={`${x},${y - 4.3} ${x + 4.6},${y} ${x},${y + 4.3} ${x - 4.6},${y}`}
          fill={palette.bg}
          stroke={strokeColor}
          strokeWidth={1.6}
        />
      )}

      {/* Accent mark > */}
      {note.isAccent && (
        <path
          d={`M ${x - 4} ${STAFF_TOP - 23} L ${x + 4} ${STAFF_TOP - 20.5} L ${x - 4} ${STAFF_TOP - 18}`}
          fill="none"
          stroke={strokeColor}
          strokeWidth={1.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </g>
  );
}

function renderRest(x: number, durationSlots: 1 | 2 | 4, palette: PaletteColors) {
  const cy = STAFF_TOP + LINE_SPACING * 2;
  if (durationSlots === 4) {
    // Quarter rest symbol
    return (
      <path
        d={`M ${x - 1.5} ${cy - 9} L ${x + 2.5} ${cy - 4} L ${x - 2} ${cy + 1} L ${x + 2.5} ${cy + 6} C ${x - 1} ${cy + 6.5} ${x - 2.5} ${cy + 9} ${x + 0.5} ${cy + 11}`}
        fill="none"
        stroke={palette.rest}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }
  if (durationSlots === 2) {
    // Eighth rest
    return (
      <g stroke={palette.rest} fill={palette.rest}>
        <circle cx={x - 1.6} cy={cy - 3.5} r={1.8} stroke="none" />
        <path
          d={`M ${x - 1.6} ${cy - 3.5} Q ${x + 2.5} ${cy - 2.5} ${x + 3.2} ${cy - 5} L ${x - 1.2} ${cy + 8}`}
          fill="none"
          strokeWidth={1.35}
          strokeLinecap="round"
        />
      </g>
    );
  }
  // Sixteenth rest
  return (
    <g stroke={palette.rest} fill={palette.rest}>
      <circle cx={x - 1.8} cy={cy - 5} r={1.6} stroke="none" />
      <circle cx={x - 2.5} cy={cy + 0.5} r={1.6} stroke="none" />
      <path
        d={`M ${x - 1.8} ${cy - 5} Q ${x + 2.2} ${cy - 4} ${x + 3} ${cy - 6} L ${x - 1.8} ${cy + 9.5}`}
        fill="none"
        strokeWidth={1.3}
        strokeLinecap="round"
      />
      <path
        d={`M ${x - 2.5} ${cy + 0.5} Q ${x + 1.2} ${cy + 1.2} ${x + 1.9} ${cy - 0.5}`}
        fill="none"
        strokeWidth={1.25}
        strokeLinecap="round"
      />
    </g>
  );
}

function renderVoiceBeamsAndStems(
  chords: SheetChordSlot[],
  voice: 'hands' | 'feet',
  measureX: number,
  measureWidth: number,
  palette: PaletteColors,
  colorizePieces: boolean,
  selectedNoteId: string | null,
  onSelectNote?: (note: SheetNoteItem) => void,
) {
  if (chords.length === 0) return null;

  const stemUp = voice === 'hands';
  const beamable = chords.filter((c) => c.durationSlots < 4);
  const useBeams = beamable.length >= 2;

  // Compute common horizontal beam Y for this beat
  let beamY = stemUp ? STAFF_TOP - 16 : STAFF_TOP + LINE_SPACING * 4 + 22;
  if (stemUp) {
    let highestPos = 8;
    for (const ch of chords) {
      for (const n of ch.notes) {
        if (n.spec.staffPos < highestPos) highestPos = n.spec.staffPos;
      }
    }
    beamY = Math.min(beamY, posToY(highestPos) - 18);
  }

  const stemXs = chords.map((ch) => {
    const cx = slotToMeasureX(ch.slot, measureX, measureWidth);
    return stemUp ? cx + 4.0 : cx - 4.0;
  });

  const secondaryOffset = stemUp ? 5.2 : -5.2;

  return (
    <g>
      {/* Individual stems, noteheads, augmentation dots & isolated flags */}
      {chords.map((chord, idx) => {
        const cx = slotToMeasureX(chord.slot, measureX, measureWidth);
        const sx = stemXs[idx];
        const topNoteY = posToY(chord.notes[0].spec.staffPos);
        const botNoteY = posToY(chord.notes[chord.notes.length - 1].spec.staffPos);
        const stemStartY = stemUp ? botNoteY : topNoteY;
        const stemEndY = useBeams
          ? beamY
          : stemUp
            ? Math.min(STAFF_TOP - 14, topNoteY - 22)
            : Math.max(STAFF_TOP + LINE_SPACING * 4 + 20, botNoteY + 22);

        const hasSelected = chord.notes.some((n) => n.id === selectedNoteId);

        return (
          <g key={`${voice}-${chord.slot}`}>
            {/* Stem */}
            <line
              x1={sx}
              y1={stemStartY}
              x2={sx}
              y2={stemEndY}
              stroke={hasSelected ? '#ff4d2e' : palette.ink}
              strokeWidth={1.3}
            />

            {/* Single-note flags when not beamed */}
            {!useBeams && chord.durationSlots <= 2 && (
              <path
                d={
                  stemUp
                    ? `M ${sx} ${stemEndY} C ${sx + 5} ${stemEndY + 2} ${sx + 7} ${stemEndY + 8} ${sx + 3.5} ${stemEndY + 13}`
                    : `M ${sx} ${stemEndY} C ${sx + 5} ${stemEndY - 2} ${sx + 7} ${stemEndY - 8} ${sx + 3.5} ${stemEndY - 13}`
                }
                fill="none"
                stroke={hasSelected ? '#ff4d2e' : palette.ink}
                strokeWidth={1.55}
                strokeLinecap="round"
              />
            )}
            {!useBeams && chord.durationSlots === 1 && (
              <path
                d={
                  stemUp
                    ? `M ${sx} ${stemEndY + 5} C ${sx + 5} ${stemEndY + 7} ${sx + 7} ${stemEndY + 13} ${sx + 3.5} ${stemEndY + 18}`
                    : `M ${sx} ${stemEndY - 5} C ${sx + 5} ${stemEndY - 7} ${sx + 7} ${stemEndY - 13} ${sx + 3.5} ${stemEndY - 18}`
                }
                fill="none"
                stroke={hasSelected ? '#ff4d2e' : palette.ink}
                strokeWidth={1.55}
                strokeLinecap="round"
              />
            )}

            {/* Augmentation dot for dotted-eighth (durationSlots === 3) */}
            {chord.durationSlots === 3 && (
              <circle
                cx={cx + 8.5}
                cy={topNoteY - 1}
                r={1.6}
                fill={palette.ink}
              />
            )}

            {/* Noteheads */}
            {chord.notes.map((note) => {
              const ny = posToY(note.spec.staffPos);
              const nColor = colorizePieces ? note.spec.color : palette.ink;
              const isSel = note.id === selectedNoteId;
              return (
                <g
                  key={note.id}
                  onClick={(e) => {
                    if (onSelectNote) {
                      e.stopPropagation();
                      onSelectNote(note);
                    }
                  }}
                >
                  <title>
                    {note.spec.label} · {note.time.toFixed(2)}s · vel {note.velocity}
                  </title>
                  {renderNotehead(cx, ny, note, nColor, palette, isSel)}
                </g>
              );
            })}
          </g>
        );
      })}

      {/* Primary 8th-note horizontal beam */}
      {useBeams && (
        <line
          x1={stemXs[0] - 0.6}
          y1={beamY}
          x2={stemXs[stemXs.length - 1] + 0.6}
          y2={beamY}
          stroke={palette.ink}
          strokeWidth={3.1}
          strokeLinecap="butt"
        />
      )}

      {/* Secondary 16th-note beams & partial stubs */}
      {useBeams &&
        chords.map((chord, idx) => {
          if (chord.durationSlots !== 1) return null;
          const prevIs16 = idx > 0 && chords[idx - 1].durationSlots === 1;
          const nextIs16 = idx < chords.length - 1 && chords[idx + 1].durationSlots === 1;

          if (nextIs16) {
            return (
              <line
                key={`b16-${idx}`}
                x1={stemXs[idx] - 0.4}
                y1={beamY + secondaryOffset}
                x2={stemXs[idx + 1] + 0.4}
                y2={beamY + secondaryOffset}
                stroke={palette.ink}
                strokeWidth={2.4}
              />
            );
          }
          if (!prevIs16) {
            // Partial 16th beamlet stub pointing inward toward neighbor
            const dir = idx === chords.length - 1 ? -1 : 1;
            return (
              <line
                key={`b16-stub-${idx}`}
                x1={stemXs[idx]}
                y1={beamY + secondaryOffset}
                x2={stemXs[idx] + dir * 7.5}
                y2={beamY + secondaryOffset}
                stroke={palette.ink}
                strokeWidth={2.4}
              />
            );
          }
          return null;
        })}
    </g>
  );
}

interface MeasureSvgProps {
  measure: SheetMeasure;
  x: number;
  width: number;
  isFirstInRow: boolean;
  isVeryFirst: boolean;
  isVeryLast: boolean;
  bpm: number;
  palette: PaletteColors;
  colorizePieces: boolean;
  selectedNoteId: string | null;
  insertInstrument: CanonicalDrumId | null;
  onSeek: (time: number) => void;
  onSelectNote?: (note: SheetNoteItem) => void;
  onInsertAt?: (time: number, instrument: CanonicalDrumId) => void;
}

const MeasureSvg = React.memo<MeasureSvgProps>(
  ({
    measure,
    x,
    width,
    isFirstInRow,
    isVeryFirst,
    isVeryLast,
    bpm,
    palette,
    colorizePieces,
    selectedNoteId,
    insertInstrument,
    onSeek,
    onSelectNote,
    onInsertAt,
  }) => {
    const contentX = isFirstInRow ? x + CLEF_WIDTH : x;
    const contentW = isFirstInRow ? width - CLEF_WIDTH : width;

    const handleMeasureClick = (e: React.MouseEvent<SVGRectElement>) => {
      const svg = e.currentTarget.ownerSVGElement;
      if (!svg) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const local = pt.matrixTransform(ctm.inverse());

      const usable = contentW - BEAT_PAD_LEFT - BEAT_PAD_RIGHT;
      const ratio = Math.max(0, Math.min(0.999, (local.x - (contentX + BEAT_PAD_LEFT)) / usable));
      const slot = Math.max(0, Math.min(15, Math.floor(ratio * 16)));
      const slotTime = measure.startTime + (slot / 16) * (measure.endTime - measure.startTime);

      if (insertInstrument && onInsertAt) {
        onInsertAt(Number(slotTime.toFixed(4)), insertInstrument);
        return;
      }
      onSeek(Number(slotTime.toFixed(4)));
    };

    const handleMeasureDoubleClick = (e: React.MouseEvent<SVGRectElement>) => {
      if (!onInsertAt) return;
      const svg = e.currentTarget.ownerSVGElement;
      if (!svg) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const local = pt.matrixTransform(ctm.inverse());

      const usable = contentW - BEAT_PAD_LEFT - BEAT_PAD_RIGHT;
      const ratio = Math.max(0, Math.min(0.999, (local.x - (contentX + BEAT_PAD_LEFT)) / usable));
      const slot = Math.max(0, Math.min(15, Math.floor(ratio * 16)));
      const slotTime = measure.startTime + (slot / 16) * (measure.endTime - measure.startTime);
      const staffPos = Math.round((local.y - STAFF_TOP) / HALF_STEP);
      const inst = insertInstrument || staffPosToInstrument(staffPos);
      onInsertAt(Number(slotTime.toFixed(4)), inst);
    };

    return (
      <g>
        {/* Interactive click target for seeking or adding notes */}
        <rect
          x={contentX}
          y={4}
          width={contentW}
          height={SYSTEM_HEIGHT - 8}
          fill="transparent"
          className={insertInstrument ? 'cursor-crosshair' : 'cursor-pointer'}
          onClick={handleMeasureClick}
          onDoubleClick={handleMeasureDoubleClick}
        />

        {/* 5 Staff Lines */}
        {[0, 1, 2, 3, 4].map((lineIdx) => {
          const ly = STAFF_TOP + lineIdx * LINE_SPACING;
          return (
            <line
              key={lineIdx}
              x1={x}
              y1={ly}
              x2={x + width}
              y2={ly}
              stroke={palette.staffLine}
              strokeWidth={1}
            />
          );
        })}

        {/* Left Barline for start of system */}
        {isFirstInRow && (
          <line
            x1={x + 0.5}
            y1={STAFF_TOP}
            x2={x + 0.5}
            y2={STAFF_TOP + LINE_SPACING * 4}
            stroke={palette.barLine}
            strokeWidth={1.6}
          />
        )}

        {/* Neutral Percussion Clef + 4/4 Time Signature */}
        {isFirstInRow && (
          <g>
            {/* Percussion Clef (two vertical bars centered on middle lines) */}
            <rect
              x={x + 12}
              y={STAFF_TOP + LINE_SPACING}
              width={3.2}
              height={LINE_SPACING * 2}
              rx={0.6}
              fill={palette.ink}
            />
            <rect
              x={x + 18.5}
              y={STAFF_TOP + LINE_SPACING}
              width={3.2}
              height={LINE_SPACING * 2}
              rx={0.6}
              fill={palette.ink}
            />

            {/* 4/4 Time Signature on first measure */}
            {isVeryFirst && (
              <g
                fill={palette.ink}
                fontFamily="Georgia, 'Times New Roman', serif"
                fontWeight="700"
                fontSize={18}
                textAnchor="middle"
              >
                <text x={x + 38} y={STAFF_TOP + 15.5}>
                  4
                </text>
                <text x={x + 38} y={STAFF_TOP + 33.5}>
                  4
                </text>
              </g>
            )}
          </g>
        )}

        {/* Tempo Marking on Measure 1 */}
        {isVeryFirst && (
          <g fill={palette.ink}>
            <ellipse
              cx={x + 14}
              cy={12.5}
              rx={3.2}
              ry={2.2}
              transform={`rotate(-18 ${x + 14} 12.5)`}
            />
            <line x1={x + 16.8} y1={12} x2={x + 16.8} y2={3.5} stroke={palette.ink} strokeWidth={1.2} />
            <text
              x={x + 22}
              y={14}
              fontSize={10.5}
              fontWeight={600}
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              = {Math.round(bpm)}
            </text>
          </g>
        )}

        {/* Measure Number */}
        <text
          x={contentX + 4}
          y={14}
          fontSize={9.5}
          fontFamily="ui-monospace, SFMono-Regular, monospace"
          fill={palette.measureNum}
        >
          {measure.number}
        </text>

        {/* Subtle beat grid guide lines (very light) */}
        {[1, 2, 3].map((b) => {
          const bx = slotToMeasureX(b * 4 - 0.5, contentX, contentW);
          return (
            <line
              key={b}
              x1={bx}
              y1={STAFF_TOP}
              x2={bx}
              y2={STAFF_TOP + LINE_SPACING * 4}
              stroke={palette.staffLine}
              strokeWidth={0.5}
              strokeDasharray="2 3"
              opacity={0.45}
            />
          );
        })}

        {/* Beats: Hands (stems up) + Rests + Feet/Kick (stems down) */}
        {measure.beats.map((beat: SheetBeat) => (
          <g key={beat.beatIndex}>
            {beat.handsRests.map((r, rIdx) => {
              // Skip quarter rest if kick plays on that beat so visual stays uncluttered
              if (r.durationSlots === 4 && beat.feet.length > 0) return null;
              const rx = slotToMeasureX(beat.beatIndex * 4 + r.subSlot, contentX, contentW);
              return <g key={`rest-${beat.beatIndex}-${rIdx}`}>{renderRest(rx, r.durationSlots, palette)}</g>;
            })}

            {renderVoiceBeamsAndStems(
              beat.hands,
              'hands',
              contentX,
              contentW,
              palette,
              colorizePieces,
              selectedNoteId,
              onSelectNote,
            )}
            {renderVoiceBeamsAndStems(
              beat.feet,
              'feet',
              contentX,
              contentW,
              palette,
              colorizePieces,
              selectedNoteId,
              onSelectNote,
            )}
          </g>
        ))}

        {/* Right Barline (Final double barline on last measure) */}
        {isVeryLast ? (
          <g>
            <line
              x1={x + width - 5.5}
              y1={STAFF_TOP}
              x2={x + width - 5.5}
              y2={STAFF_TOP + LINE_SPACING * 4}
              stroke={palette.barLine}
              strokeWidth={1.1}
            />
            <line
              x1={x + width - 1.5}
              y1={STAFF_TOP}
              x2={x + width - 1.5}
              y2={STAFF_TOP + LINE_SPACING * 4}
              stroke={palette.ink}
              strokeWidth={3.2}
            />
          </g>
        ) : (
          <line
            x1={x + width - 0.5}
            y1={STAFF_TOP}
            x2={x + width - 0.5}
            y2={STAFF_TOP + LINE_SPACING * 4}
            stroke={palette.barLine}
            strokeWidth={1.15}
          />
        )}
      </g>
    );
  },
);

MeasureSvg.displayName = 'MeasureSvg';

/** Mini visual legend showing each drum piece's staff position & symbol */
const DrumLegendStrip: React.FC<{ palette: PaletteColors; colorizePieces: boolean }> = ({
  palette,
  colorizePieces,
}) => (
  <div
    className="px-3 py-2 border-b flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]"
    style={{
      backgroundColor: palette.bg,
      borderColor: palette === PAPER_PALETTE ? 'rgba(24,24,27,0.12)' : 'rgba(255,255,255,0.07)',
      color: palette.ink,
    }}
  >
    {LEGEND_ORDER.map((id) => {
      const spec: DrumStaffSpec = DRUM_STAFF_SPEC[id];
      const miniTop = 15;
      const miniSpace = 5.5;
      const ny = miniTop + spec.staffPos * (miniSpace / 2);
      const col = colorizePieces ? spec.color : palette.ink;
      const fakeNote: SheetNoteItem = {
        id: `leg-${id}`,
        time: 0,
        instrument: id,
        velocity: 100,
        spec,
        isGhost: false,
        isAccent: false,
      };
      return (
        <div key={id} className="inline-flex items-center gap-1.5 shrink-0">
          <svg width={24} height={44} viewBox="0 0 24 44" className="shrink-0">
            {[0, 1, 2, 3, 4].map((l) => (
              <line
                key={l}
                x1={2}
                y1={miniTop + l * miniSpace}
                x2={22}
                y2={miniTop + l * miniSpace}
                stroke={palette.staffLine}
                strokeWidth={0.75}
              />
            ))}
            {spec.ledgerAbove && (
              <line
                x1={6}
                y1={miniTop - miniSpace}
                x2={18}
                y2={miniTop - miniSpace}
                stroke={palette.staffLine}
                strokeWidth={0.9}
              />
            )}
            <g transform={`translate(12, ${ny}) scale(0.68) translate(-12, ${-ny})`}>
              {renderNotehead(12, ny, fakeNote, col, palette, false)}
            </g>
          </svg>
          <span style={{ color: palette.muted }} className="text-[10px] font-medium">
            {spec.label}
          </span>
        </div>
      );
    })}
  </div>
);

export const DrumSheetMusic: React.FC<DrumSheetMusicProps> = ({
  events,
  metadata,
  difficulty,
  currentTimeRef,
  isPlaying,
  variant,
  embedded = false,
  onSeek,
  toolbarPrefix,
  selectedNoteId = null,
  onSelectNote,
  onAddNote,
  onDeleteNote,
  onUpdateNote,
  onPreviewHit,
}) => {
  const [paperMode, setPaperMode] = useState(false);
  const [colorizePieces, setColorizePieces] = useState(true);
  const [showLegend, setShowLegend] = useState(variant === 'sheet' && !embedded);
  const [layoutMode, setLayoutMode] = useState<'horizontal' | 'page'>(
    variant === 'editor' ? 'horizontal' : 'page',
  );
  const [autoFollow, setAutoFollow] = useState(true);
  const [zoom, setZoom] = useState(1.0);
  const [insertInstrument, setInsertInstrument] = useState<CanonicalDrumId | null>(null);
  const [renderingPrint, setRenderingPrint] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const pageScrollRef = useRef<HTMLDivElement | null>(null);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const pagePlayheadRef = useRef<HTMLDivElement | null>(null);
  const printHostRef = useRef<HTMLDivElement | null>(null);
  const pendingPrintWinRef = useRef<Window | null>(null);

  const sheet = useMemo(
    () => buildDrumSheet(events, metadata.bpm, metadata.length),
    [events, metadata.bpm, metadata.length],
  );

  const selectedNote = useMemo(
    () => (selectedNoteId ? events.find((e) => e.id === selectedNoteId) || null : null),
    [events, selectedNoteId],
  );

  const palette = paperMode ? PAPER_PALETTE : DARK_PALETTE;
  const measureWidth = Math.round(230 * zoom);
  const firstMeasureWidth = measureWidth + CLEF_WIDTH;

  const horizontalTotalWidth =
    firstMeasureWidth + Math.max(0, sheet.measures.length - 1) * measureWidth + 24;

  // Page layout: 4 measures per row (or 2-3 on narrow viewports)
  const barsPerRow = 4;
  const pageRowWidth = 1040;
  const pageRows = useMemo(() => {
    const rows: SheetMeasure[][] = [];
    for (let i = 0; i < sheet.measures.length; i += barsPerRow) {
      rows.push(sheet.measures.slice(i, i + barsPerRow));
    }
    return rows;
  }, [sheet.measures]);

  // Helper: map song time -> pixel X in horizontal scroll mode
  const timeToHorizontalX = useCallback(
    (t: number): number => {
      if (sheet.barDuration <= 0) return CLEF_WIDTH + BEAT_PAD_LEFT;
      const clamped = Math.max(0, Math.min(sheet.totalDuration, t));
      const mIdx = Math.min(sheet.measures.length - 1, Math.floor(clamped / sheet.barDuration));
      const frac = Math.max(0, Math.min(1, (clamped - mIdx * sheet.barDuration) / sheet.barDuration));
      const mContentX = mIdx === 0 ? CLEF_WIDTH : firstMeasureWidth + (mIdx - 1) * measureWidth;
      const usable = measureWidth - BEAT_PAD_LEFT - BEAT_PAD_RIGHT;
      return mContentX + BEAT_PAD_LEFT + frac * usable;
    },
    [sheet.barDuration, sheet.totalDuration, sheet.measures.length, firstMeasureWidth, measureWidth],
  );

  // 60fps Live Playhead Animation (Horizontal & Page Modes — zero React re-renders!)
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const t = currentTimeRef.current;

      if (layoutMode === 'horizontal' && playheadRef.current) {
        const x = timeToHorizontalX(t);
        playheadRef.current.style.transform = `translateX(${x}px)`;
        if (isPlaying && autoFollow && scrollRef.current) {
          const sc = scrollRef.current;
          const viewW = sc.clientWidth;
          if (x > sc.scrollLeft + viewW * 0.78 || x < sc.scrollLeft + 24) {
            sc.scrollLeft = Math.max(0, x - viewW * 0.22);
          }
        }
      } else if (layoutMode === 'page' && pagePlayheadRef.current && pageContainerRef.current) {
        const clamped = Math.max(0, Math.min(sheet.totalDuration, t));
        const mIdx = Math.min(sheet.measures.length - 1, Math.floor(clamped / sheet.barDuration));
        const rowIdx = Math.floor(mIdx / barsPerRow);
        const colIdx = mIdx % barsPerRow;
        const frac = Math.max(0, Math.min(1, (clamped - mIdx * sheet.barDuration) / sheet.barDuration));

        const containerW = pageContainerRef.current.clientWidth;
        const scale = containerW / pageRowWidth;
        const innerW = pageRowWidth - CLEF_WIDTH;
        const barW = innerW / barsPerRow;
        const usable = barW - BEAT_PAD_LEFT - BEAT_PAD_RIGHT;
        const svgX = CLEF_WIDTH + colIdx * barW + BEAT_PAD_LEFT + frac * usable;
        const svgY = rowIdx * SYSTEM_HEIGHT;
        const pxY = svgY * scale;
        const rowH = SYSTEM_HEIGHT * scale;

        pagePlayheadRef.current.style.transform = `translate(${svgX * scale}px, ${pxY}px)`;
        pagePlayheadRef.current.style.height = `${rowH}px`;

        if (isPlaying && autoFollow && pageScrollRef.current) {
          const sc = pageScrollRef.current;
          const viewH = sc.clientHeight;
          const topBound = sc.scrollTop + 16;
          const botBound = sc.scrollTop + viewH - rowH - 16;
          if (pxY < topBound || pxY > botBound) {
            sc.scrollTop = Math.max(0, pxY - viewH * 0.22);
          }
        }
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [layoutMode, isPlaying, autoFollow, currentTimeRef, timeToHorizontalX, sheet.barDuration, sheet.totalDuration, sheet.measures.length]);

  // Delete key shortcut when a note is selected in Editor mode
  useEffect(() => {
    if (variant !== 'editor' || !selectedNoteId || !onDeleteNote || !onSelectNote) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        onDeleteNote(selectedNoteId);
        onSelectNote(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [variant, selectedNoteId, onDeleteNote, onSelectNote]);

  const handleSelectNote = useCallback(
    (note: SheetNoteItem) => {
      if (onSelectNote) {
        onSelectNote(note.id);
      }
      if (onPreviewHit) {
        onPreviewHit(note.instrument, note.velocity);
      }
      if (variant === 'sheet') {
        onSeek(note.time);
      }
    },
    [onSelectNote, onPreviewHit, variant, onSeek],
  );

  const handleInsertAt = useCallback(
    (time: number, instrument: CanonicalDrumId) => {
      if (!onAddNote) return;
      onAddNote(time, instrument, 108);
      onPreviewHit?.(instrument, 108);
    },
    [onAddNote, onPreviewHit],
  );

  const handleDownloadMusicXml = () => {
    const xml = buildDrumMusicXml(metadata, events, difficulty);
    const safeName = (metadata.title || 'Paradiddle_Partitura').replace(/[^\w\-]+/g, '_');
    const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}_${difficulty}.musicxml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintPdf = () => {
    const win = window.open('', '_blank', 'width=1120,height=820');
    if (!win) return;
    pendingPrintWinRef.current = win;
    setRenderingPrint(true);
  };

  useEffect(() => {
    if (!renderingPrint) return;
    const win = pendingPrintWinRef.current;
    const host = printHostRef.current;
    if (!win || !host) {
      setRenderingPrint(false);
      return;
    }

    const escHtml = (s: string) =>
      String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));
    const safeTitle = escHtml(metadata.title || 'Partitura de Bateria');
    const safeArtist = escHtml(metadata.artist || '');
    const safeDiff = escHtml(difficulty);
    const contentMarkup = host.innerHTML;

    win.document.write(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle} — Partitura de Bateria (${safeDiff})</title>
  <style>
    @page { size: A4 landscape; margin: 11mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; color: #18181b; background: #fff; margin: 0; padding: 12px; }
    .head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1.5px solid #18181b; padding-bottom: 8px; margin-bottom: 10px; }
    .head h1 { font-size: 20px; margin: 0; }
    .head .sub { font-size: 13px; color: #52525b; margin-top: 2px; }
    .head .meta { font-family: ui-monospace, monospace; font-size: 11px; color: #3f3f46; text-align: right; }
    .legend { display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 6px 0 10px; margin-bottom: 10px; border-bottom: 1px solid #e4e4e7; font-size: 10px; color: #3f3f46; }
    .legend-item { display: inline-flex; align-items: center; gap: 4px; }
    svg.score-svg { width: 100%; height: auto; display: block; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h1>${safeTitle}</h1>
      <div class="sub">${safeArtist}</div>
    </div>
    <div class="meta">
      <div>Bateria · ${safeDiff} · 4/4 · ♩ = ${Math.round(sheet.bpm)} BPM</div>
      <div>${sheet.measures.length} compassos · ${sheet.totalNotes} notas · Paradiddle Studio</div>
    </div>
  </div>
  ${contentMarkup}
  <script>window.onload = () => { setTimeout(() => { window.print(); }, 220); };</script>
</body>
</html>`);
    win.document.close();
    pendingPrintWinRef.current = null;
    setRenderingPrint(false);
  }, [renderingPrint, metadata.title, metadata.artist, difficulty, sheet.bpm, sheet.measures.length, sheet.totalNotes]);

  return (
    <div
      className={`flex flex-col select-none ${
        embedded
          ? 'h-full bg-[#09090b] overflow-hidden'
          : variant === 'editor'
            ? 'h-full bg-[#09090b] border-t border-white/[0.08]'
            : 'rounded-xl bg-[#111114] border border-white/[0.09] overflow-hidden'
      }`}
    >
      {/* Toolbar */}
      <div className="min-h-9 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 bg-[#111114] border-b border-white/[0.07] text-xs shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          {toolbarPrefix}

          {!toolbarPrefix && !embedded && (
            <span className="text-xs font-semibold text-zinc-100">Partitura de Bateria</span>
          )}

          <span className="text-[10px] font-mono tabular-nums text-zinc-500">
            {sheet.measures.length} comp. · {sheet.totalNotes} notas · {Math.round(sheet.bpm)} BPM · {difficulty}
          </span>

          <div className="h-3.5 w-px bg-white/[0.08]" />
          <div className="inline-flex items-center bg-[#09090b] border border-white/[0.08] rounded p-0.5">
            <button
              type="button"
              onClick={() => setLayoutMode('page')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition ${
                layoutMode === 'page' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Página
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('horizontal')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition ${
                layoutMode === 'horizontal' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Contínua
            </button>
          </div>

          {/* Quick Note Insertion Brush in Studio Editor */}
          {variant === 'editor' && layoutMode === 'horizontal' && onAddNote && (
            <>
              <div className="h-3.5 w-px bg-white/[0.08]" />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setInsertInstrument((cur) => (cur ? null : 'snare'))}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border transition ${
                    insertInstrument
                      ? 'bg-[#ff4d2e]/20 border-[#ff4d2e]/50 text-[#ff826c]'
                      : 'bg-[#09090b] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                  }`}
                  title="Ativar pincel para clicar na pauta e inserir notas (ou dê duplo clique na pauta)"
                >
                  <Plus className="w-3 h-3" />
                  Inserir
                </button>
                {insertInstrument && (
                  <div className="flex items-center gap-0.5 bg-[#09090b] border border-white/[0.08] rounded p-0.5">
                    {QUICK_ADD_DRUMS.map((id) => {
                      const sp = DRUM_STAFF_SPEC[id];
                      const active = insertInstrument === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setInsertInstrument(id)}
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono transition ${
                            active ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                          title={sp.label}
                        >
                          {sp.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Selected Note Quick Inspector (Editor) */}
          {variant === 'editor' && selectedNote && onUpdateNote && onDeleteNote && onSelectNote && (
            <div className="flex items-center gap-2 bg-[#18181c] border border-white/15 rounded px-2 py-0.5 text-[10px]">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: DRUM_STAFF_SPEC[selectedNote.instrument].color }}
              />
              <span className="font-mono text-zinc-200">
                {DRUM_STAFF_SPEC[selectedNote.instrument].shortLabel}
              </span>
              <span className="font-mono tabular-nums text-zinc-400">{selectedNote.time.toFixed(3)}s</span>
              <input
                type="range"
                min={20}
                max={127}
                value={selectedNote.velocity}
                onChange={(e) => onUpdateNote(selectedNote.id, { velocity: Number(e.target.value) })}
                className="w-14"
              />
              <span className="font-mono tabular-nums text-zinc-300 w-5">{selectedNote.velocity}</span>
              <button
                type="button"
                onClick={() => {
                  onDeleteNote(selectedNote.id);
                  onSelectNote(null);
                }}
                className="text-zinc-400 hover:text-rose-400"
                title="Excluir nota (Delete)"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowLegend((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border transition ${
              showLegend
                ? 'bg-zinc-800 border-white/15 text-zinc-100'
                : 'border-white/[0.08] text-zinc-400 hover:text-zinc-200'
            }`}
            title="Mostrar/ocultar legenda das peças na pauta"
          >
            <BookOpen className="w-3 h-3" />
            Legenda
          </button>

          <button
            type="button"
            onClick={() => setColorizePieces((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border transition ${
              colorizePieces
                ? 'bg-zinc-800 border-white/15 text-zinc-100'
                : 'border-white/[0.08] text-zinc-400 hover:text-zinc-200'
            }`}
            title="Alternar entre notas coloridas por peça e tinta clássica"
          >
            <Palette className="w-3 h-3" />
            Cores
          </button>

          <button
            type="button"
            onClick={() => setPaperMode((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border border-white/[0.08] text-zinc-300 hover:text-white hover:bg-white/[0.05] transition"
            title={paperMode ? 'Mudar para modo escuro' : 'Mudar para folha clara (leitura/impressão)'}
          >
            {paperMode ? <Moon className="w-3 h-3" /> : <Sun className="w-3 h-3" />}
            {paperMode ? 'Escuro' : 'Papel'}
          </button>

          <button
            type="button"
            onClick={() => setAutoFollow((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] border transition ${
              autoFollow
                ? 'bg-zinc-800 border-white/15 text-zinc-100'
                : 'border-white/[0.08] text-zinc-500 hover:text-zinc-300'
            }`}
            title="Acompanhar automaticamente a agulha durante a reprodução"
          >
            Seguir
          </button>

          {layoutMode === 'horizontal' && (
            <div className="flex items-center gap-0.5 bg-[#09090b] border border-white/[0.08] rounded px-1 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
                className="text-zinc-400 hover:text-white p-0.5"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <span className="text-[10px] font-mono tabular-nums text-zinc-400 w-8 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.15).toFixed(2))))}
                className="text-zinc-400 hover:text-white p-0.5"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleDownloadMusicXml}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 transition"
            title="Baixar partitura padrão MusicXML (.musicxml) para MuseScore, Guitar Pro, Finale ou Sibelius"
          >
            <Download className="w-3 h-3" />
            MusicXML
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 transition"
            title="Imprimir ou salvar partitura em PDF"
          >
            <Printer className="w-3 h-3" />
            PDF
          </button>
        </div>
      </div>

      {/* Collapsible Visual Drum Key Legend */}
      {showLegend && <DrumLegendStrip palette={palette} colorizePieces={colorizePieces} />}

      {/* Sheet Music Canvas */}
      {layoutMode === 'horizontal' ? (
        <div
          ref={scrollRef}
          className={`relative overflow-x-auto overflow-y-auto ${
            variant === 'editor' || embedded ? 'flex-1 min-h-0' : 'h-[175px]'
          }`}
          style={{ backgroundColor: palette.bg }}
        >
          <div
            className="relative flex items-center min-h-full py-2"
            style={{ width: horizontalTotalWidth }}
          >
            {/* 60fps Live Playhead */}
            <div
              ref={playheadRef}
              className="pointer-events-none absolute top-1 bottom-1 w-[2px] bg-[#ff4d2e] z-20 will-change-transform"
              style={{ left: 0 }}
            >
              <div className="w-2.5 h-2.5 -ml-[4px] rounded-full bg-[#ff4d2e] shadow" />
            </div>

            <svg
              width={horizontalTotalWidth}
              height={SYSTEM_HEIGHT}
              viewBox={`0 0 ${horizontalTotalWidth} ${SYSTEM_HEIGHT}`}
              className="block"
            >
              {sheet.measures.map((m, idx) => {
                const mx = idx === 0 ? 0 : firstMeasureWidth + (idx - 1) * measureWidth;
                const mw = idx === 0 ? firstMeasureWidth : measureWidth;
                return (
                  <MeasureSvg
                    key={m.index}
                    measure={m}
                    x={mx}
                    width={mw}
                    isFirstInRow={idx === 0}
                    isVeryFirst={idx === 0}
                    isVeryLast={idx === sheet.measures.length - 1}
                    bpm={sheet.bpm}
                    palette={palette}
                    colorizePieces={colorizePieces}
                    selectedNoteId={selectedNoteId}
                    insertInstrument={variant === 'editor' ? insertInstrument : null}
                    onSeek={onSeek}
                    onSelectNote={handleSelectNote}
                    onInsertAt={variant === 'editor' && onAddNote ? handleInsertAt : undefined}
                  />
                );
              })}
            </svg>
          </div>
        </div>
      ) : (
        <div
          ref={pageScrollRef}
          className={`overflow-y-auto p-4 sm:p-5 ${
            variant === 'editor' || embedded ? 'flex-1 min-h-0' : 'max-h-[540px]'
          }`}
          style={{ backgroundColor: palette.bg }}
        >
          <div ref={pageContainerRef} className="relative w-full">
            {/* Live synced playhead across multi-row sheet */}
            <div
              ref={pagePlayheadRef}
              className="pointer-events-none absolute top-0 left-0 w-[2px] bg-[#ff4d2e]/90 z-20 will-change-transform rounded-full"
              style={{ height: SYSTEM_HEIGHT }}
            />

            <svg
              viewBox={`0 0 ${pageRowWidth} ${Math.max(SYSTEM_HEIGHT, pageRows.length * SYSTEM_HEIGHT)}`}
              className="w-full h-auto block"
            >
              {pageRows.map((rowMeasures, rowIdx) => {
                const rowY = rowIdx * SYSTEM_HEIGHT;
                const innerW = pageRowWidth - CLEF_WIDTH;
                const barW = innerW / barsPerRow;

                return (
                  <g key={rowIdx} transform={`translate(0, ${rowY})`}>
                    {rowMeasures.map((m, colIdx) => {
                      const isFirstInRow = colIdx === 0;
                      const mx = isFirstInRow ? 0 : CLEF_WIDTH + colIdx * barW;
                      const mw = isFirstInRow ? CLEF_WIDTH + barW : barW;
                      return (
                        <MeasureSvg
                          key={m.index}
                          measure={m}
                          x={mx}
                          width={mw}
                          isFirstInRow={isFirstInRow}
                          isVeryFirst={m.index === 0}
                          isVeryLast={m.index === sheet.measures.length - 1}
                          bpm={sheet.bpm}
                          palette={palette}
                          colorizePieces={colorizePieces}
                          selectedNoteId={selectedNoteId}
                          insertInstrument={null}
                          onSeek={onSeek}
                          onSelectNote={handleSelectNote}
                        />
                      );
                    })}
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      )}

      {/* Subtle footer hint */}
      {variant === 'editor' && (
        <div className="px-3 py-1 bg-[#111114] border-t border-white/[0.06] flex items-center justify-between text-[10px] text-zinc-500 shrink-0">
          <span>
            Clique em qualquer compasso para avançar · Clique em uma nota para selecionar/editar · Duplo clique na pauta para adicionar nota
          </span>
          <span className="font-mono">PAS 5-Line · 4/4</span>
        </div>
      )}

      {/* Ephemeral 1-frame A4 Print Renderer (always crisp black ink on white paper) */}
      {renderingPrint && (
        <div ref={printHostRef} style={{ position: 'fixed', left: -99999, top: 0, width: 1040 }}>
          <div className="legend">
            {LEGEND_ORDER.map((id) => {
              const sp = DRUM_STAFF_SPEC[id];
              const miniTop = 15;
              const miniSpace = 5.5;
              const ny = miniTop + sp.staffPos * (miniSpace / 2);
              const fakeNote: SheetNoteItem = {
                id: `pr-leg-${id}`,
                time: 0,
                instrument: id,
                velocity: 100,
                spec: sp,
                isGhost: false,
                isAccent: false,
              };
              return (
                <span key={id} className="legend-item">
                  <svg width={22} height={42} viewBox="0 0 24 44">
                    {[0, 1, 2, 3, 4].map((l) => (
                      <line
                        key={l}
                        x1={2}
                        y1={miniTop + l * miniSpace}
                        x2={22}
                        y2={miniTop + l * miniSpace}
                        stroke="rgba(24,24,27,0.34)"
                        strokeWidth={0.75}
                      />
                    ))}
                    <g transform={`translate(12, ${ny}) scale(0.68) translate(-12, ${-ny})`}>
                      {renderNotehead(12, ny, fakeNote, '#18181b', PAPER_PALETTE, false)}
                    </g>
                  </svg>
                  <span>{sp.label}</span>
                </span>
              );
            })}
          </div>
          <svg
            className="score-svg"
            viewBox={`0 0 ${pageRowWidth} ${Math.max(SYSTEM_HEIGHT, pageRows.length * SYSTEM_HEIGHT)}`}
          >
            {pageRows.map((rowMeasures, rowIdx) => {
              const rowY = rowIdx * SYSTEM_HEIGHT;
              const innerW = pageRowWidth - CLEF_WIDTH;
              const barW = innerW / barsPerRow;
              return (
                <g key={rowIdx} transform={`translate(0, ${rowY})`}>
                  {rowMeasures.map((m, colIdx) => {
                    const isFirstInRow = colIdx === 0;
                    const mx = isFirstInRow ? 0 : CLEF_WIDTH + colIdx * barW;
                    const mw = isFirstInRow ? CLEF_WIDTH + barW : barW;
                    return (
                      <MeasureSvg
                        key={m.index}
                        measure={m}
                        x={mx}
                        width={mw}
                        isFirstInRow={isFirstInRow}
                        isVeryFirst={m.index === 0}
                        isVeryLast={m.index === sheet.measures.length - 1}
                        bpm={sheet.bpm}
                        palette={PAPER_PALETTE}
                        colorizePieces={false}
                        selectedNoteId={null}
                        insertInstrument={null}
                        onSeek={() => {}}
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
};
