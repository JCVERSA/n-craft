/*
 * From Uiverse.io by dexter-st
 * https://uiverse.io/dexter-st/shy-ladybug-52
 * MIT License — Copyright (c) dexter-st
 */

import { useMemo, useState } from 'react';
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { PanelSimulation } from '../../state/usePanelSimulation.ts';
import { useNebulaMotion } from '../../motion/MotionProvider.tsx';
import './InteractiveCalendarCard.css';

interface CalendarEventMarker {
  id: string;
  kind: 'snapshot' | 'activity' | 'restart';
  title: string;
  timeLabel: string;
}

function toLocalDateKey(year: number, monthZero: number, day: number): string {
  const mm = String(monthZero + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

function dateKeyFromIso(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  return toLocalDateKey(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function InteractiveCalendarCard({ sim }: { sim: PanelSimulation }) {
  const { reducedMotion } = useNebulaMotion();
  const today = useMemo(() => new Date(), []);
  const todayKey = toLocalDateKey(today.getFullYear(), today.getMonth(), today.getDate());

  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [selectedKey, setSelectedKey] = useState(todayKey);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventMarker[]>();
    const addEvent = (key: string, event: CalendarEventMarker) => {
      const existing = map.get(key) ?? [];
      existing.push(event);
      map.set(key, existing);
    };

    for (const snap of sim.snapshots) {
      const key = dateKeyFromIso(snap.createdAt);
      addEvent(key, {
        id: `snap-${snap.id}`,
        kind: 'snapshot',
        title: `Snapshot: ${snap.worldName}`,
        timeLabel: snap.reason,
      });
    }

    for (const evt of sim.activityEvents) {
      const key = dateKeyFromIso(evt.timestamp);
      addEvent(key, {
        id: `evt-${evt.id}`,
        kind: 'activity',
        title: evt.action,
        timeLabel: evt.category,
      });
    }

    for (const rep of sim.diagnosticReports) {
      const key = dateKeyFromIso(rep.createdAt);
      addEvent(key, {
        id: `rep-${rep.id}`,
        kind: 'activity',
        title: `Diagnostics (${rep.overallStatus})`,
        timeLabel: `${rep.passedCount}/${rep.passedCount + rep.warningCount + rep.failedCount} OK`,
      });
    }

    if (sim.restartSettings.enabled) {
      addEvent(todayKey, {
        id: 'daily-restart-today',
        kind: 'restart',
        title: 'Daily restart window',
        timeLabel: `${sim.restartSettings.time} ${sim.restartSettings.timeZone}`,
      });
    }

    return map;
  }, [
    sim.activityEvents,
    sim.diagnosticReports,
    sim.restartSettings.enabled,
    sim.restartSettings.time,
    sim.restartSettings.timeZone,
    sim.snapshots,
    todayKey,
  ]);

  const calendarCells = useMemo(() => {
    const firstDayOfWeek = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ day: number | null; key: string | null }> = [];

    for (let i = 0; i < firstDayOfWeek; i++) {
      cells.push({ day: null, key: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, key: toLocalDateKey(viewYear, viewMonth, d) });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ day: null, key: null });
    }
    return cells;
  }, [viewMonth, viewYear]);

  const shiftMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  };

  const selectedEvents = eventsByDate.get(selectedKey) ?? [];

  return (
    <section aria-label="Operations schedule calendar" className="uiv-cal">
      {/* Expandable Notch Header */}
      <div className="uiv-cal__notch-wrap">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="uiv-cal-body"
          onClick={() => setExpanded((prev) => !prev)}
          className="uiv-cal__notch"
        >
          <span className="uiv-cal__notch-dot" aria-hidden="true" />
          <span>{sim.restartSettings.enabled ? `Daily Restart ${sim.restartSettings.time}` : 'Manual Schedule'}</span>
          <ChevronDown
            size={12}
            className={`transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {/* Month & Controls Header */}
      <div className="flex items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <CalendarIcon size={15} className="text-[#A78BFA]" aria-hidden="true" />
          <h2 className="text-sm font-bold text-[#F3EEFC]">
            {MONTH_NAMES[viewMonth]} {viewYear}
          </h2>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setViewYear(today.getFullYear());
              setViewMonth(today.getMonth());
              setSelectedKey(todayKey);
            }}
            className="rounded-md bg-[#1C1728] px-2 py-1 font-mono text-[10.5px] font-semibold text-[#69E5EA] hover:bg-[#241A35]"
          >
            Today
          </button>
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => shiftMonth(-1)}
            className="grid h-7 w-7 place-items-center rounded-md bg-[#1C1728] text-[#B8AED0] hover:bg-[#241A35] hover:text-[#F3EEFC]"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => shiftMonth(1)}
            className="grid h-7 w-7 place-items-center rounded-md bg-[#1C1728] text-[#B8AED0] hover:bg-[#241A35] hover:text-[#F3EEFC]"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* Calendar Grid */}
      <div className="uiv-cal__grid" role="group" aria-label={`${MONTH_NAMES[viewMonth]} ${viewYear}`}>
        {WEEKDAYS.map((day) => (
          <div key={day} className="uiv-cal__weekday">
            {day}
          </div>
        ))}
        {calendarCells.map((cell, index) => {
          if (!cell.day || !cell.key) {
            return <div key={`empty-${index}`} className="uiv-cal__day uiv-cal__day--outside" aria-hidden="true" />;
          }
          const isToday = cell.key === todayKey;
          const isSelected = cell.key === selectedKey;
          const dayEvents = eventsByDate.get(cell.key) ?? [];
          const hasEvents = dayEvents.length > 0;
          const hasSnap = dayEvents.some((e) => e.kind === 'snapshot');
          const hasAct = dayEvents.some((e) => e.kind === 'activity');
          const hasRestart = dayEvents.some((e) => e.kind === 'restart');
          const showTooltip = hasEvents && hoveredKey === cell.key;

          return (
            <div
              key={cell.key}
              className="uiv-cal__cell"
              onMouseEnter={() => {
                if (hasEvents) setHoveredKey(cell.key);
              }}
              onMouseLeave={() => {
                if (hoveredKey === cell.key) setHoveredKey(null);
              }}
            >
              <button
                type="button"
                aria-label={`${cell.key}${hasEvents ? `, ${dayEvents.length} simulated events` : ''}`}
                aria-pressed={isSelected}
                onFocus={() => {
                  if (hasEvents) setHoveredKey(cell.key);
                }}
                onBlur={() => {
                  if (hoveredKey === cell.key) setHoveredKey(null);
                }}
                onClick={() => {
                  setSelectedKey(cell.key!);
                  setExpanded(true);
                }}
                className={`uiv-cal__day ${isToday ? 'uiv-cal__day--today' : ''} ${
                  isSelected ? 'uiv-cal__day--selected' : ''
                } ${hasEvents ? 'uiv-cal__day--has-events' : ''}`.trim()}
              >
                <span>{cell.day}</span>
                {hasEvents && (
                  <span className="uiv-cal__dots" aria-hidden="true">
                    {hasSnap && <span className="uiv-cal__dot uiv-cal__dot--snapshot" />}
                    {hasAct && <span className="uiv-cal__dot uiv-cal__dot--activity" />}
                    {hasRestart && <span className="uiv-cal__dot uiv-cal__dot--restart" />}
                  </span>
                )}
              </button>

              {showTooltip && (
                <div className="uiv-cal__tooltip" role="tooltip">
                  <div className="uiv-cal__tooltip-head">{cell.key}</div>
                  <div className="uiv-cal__tooltip-line">
                    {dayEvents[0].title}
                    {dayEvents.length > 1 ? ` (+${dayEvents.length - 1} more)` : ''}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Expandable Event Details Footer */}
      <div
        id="uiv-cal-body"
        aria-hidden={!expanded}
        inert={!expanded ? true : undefined}
        data-expanded={expanded ? 'true' : 'false'}
        data-reduced={reducedMotion ? 'true' : 'false'}
        className="nc-grid-collapse"
      >
        <div className="nc-grid-collapse__inner">
          <div className="mt-3 border-t border-white/[0.06] pt-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-[#A78BFA]">{selectedKey}</span>
              <span className="text-[11px] text-[#8D83A6] tabular-nums">
                {selectedEvents.length} event(s)
              </span>
            </div>

            {selectedEvents.length === 0 ? (
              <p className="mt-1.5 text-xs text-[#8D83A6]">
                No snapshots or logged operations on this date. Select today or a marked day.
              </p>
            ) : (
              <ul className="mt-2 grid gap-1.5 max-h-36 overflow-y-auto">
                {selectedEvents.slice(0, 4).map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#120E1B] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-medium text-[#F3EEFC]">{item.title}</span>
                    <span className="shrink-0 font-mono text-[10px] text-[#69E5EA]">
                      {item.timeLabel}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
