// Adapted from JCVERSA/noto (mcversionselectionanimation.txt); animation and interaction model retained.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons';

import './GlideSelect.css';

const SIZES = {
  sm: { chip: 28, row: 26, font: 12 },
  md: { chip: 32, row: 30, font: 13 },
  lg: { chip: 44, row: 40, font: 14 }
};
const GAP = 1;
const MENU_GAP = 6;
const DEFAULT_OPTIONS = ['One', 'Two', 'Three'];

const norm = o => (typeof o === 'string' ? { value: o, label: o } : o);
const textOf = it => (typeof it.label === 'string' ? it.label : it.value);
const typeaheadIndex = (items, from, ch) => {
  const c = ch.toLowerCase();
  const n = items.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (textOf(items[i]).toLowerCase().startsWith(c)) return i;
  }
  return from;
};

export default function GlideSelect({
  options = DEFAULT_OPTIONS,
  value,
  defaultValue,
  onChange,
  placeholder = 'Select…',
  showTags = true,
  accentColor = '#f5f5f5',
  surfaceColor = '#27272a',
  highlightColor = '#3f3f46',
  textColor = '#f5f5f5',
  size = 'md',
  radius = 10,
  menuWidth = 176,
  placement = 'bottom',
  align = 'left',
  popDuration = 180,
  glideDuration = 220,
  rememberPosition = true,
  disabled = false,
  ariaLabel = 'Select',
  labelledBy,
  describedBy,
  required = false,
  invalid,
  className = ''
}) {
  const items = useMemo(() => options.map(norm), [options]);
  const [inner, setInner] = useState(defaultValue ?? '');
  const current = value ?? inner;
  const selected = items.findIndex(it => it.value === current);
  const isInvalid = invalid ?? (required && selected < 0);
  const [phase, setPhase] = useState('closed');
  const [active, setActive] = useState(null);
  const [side, setSide] = useState(placement);
  const [menuStyle, setMenuStyle] = useState({});
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const pillRef = useRef(null);
  const instant = useRef(false);
  const closeTimer = useRef(undefined);
  const scrub = useRef(null);
  const id = useId();
  const S = SIZES[size] ?? SIZES.md;
  const step = S.row + GAP;
  const popOut = Math.round((popDuration * 2) / 3);

  const positionMenu = useCallback(() => {
    const el = menuRef.current;
    const anchor = triggerRef.current ?? rootRef.current;
    if (!el || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const viewportPadding = 12;
    const roomBelow = Math.max(0, window.innerHeight - r.bottom - MENU_GAP - viewportPadding);
    const roomAbove = Math.max(0, r.top - MENU_GAP - viewportPadding);
    const desiredHeight = Math.min(el.scrollHeight, 360, Math.max(48, window.innerHeight - viewportPadding * 2));
    const preferredSpace = placement === 'top' ? roomAbove : roomBelow;
    const alternateSpace = placement === 'top' ? roomBelow : roomAbove;
    const nextSide = preferredSpace < desiredHeight && alternateSpace > preferredSpace
      ? placement === 'top' ? 'bottom' : 'top'
      : placement;
    const availableSpace = nextSide === 'top' ? roomAbove : roomBelow;
    const width = Math.min(Math.max(r.width, menuWidth), Math.max(160, window.innerWidth - viewportPadding * 2));
    const rawLeft = align === 'right' ? r.right - width : r.left;
    const left = Math.max(viewportPadding, Math.min(rawLeft, window.innerWidth - width - viewportPadding));
    setSide(nextSide);
    setMenuStyle({
      position: 'fixed',
      left: `${left}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(48, Math.min(desiredHeight, availableSpace))}px`,
      ...(nextSide === 'top'
        ? { bottom: `${Math.max(viewportPadding, window.innerHeight - r.top + MENU_GAP)}px`, top: 'auto' }
        : { top: `${r.bottom + MENU_GAP}px`, bottom: 'auto' }),
    });
  }, [align, menuWidth, placement]);

  useLayoutEffect(() => {
    if (phase !== 'open') return;
    const el = menuRef.current;
    if (!el) return;
    positionMenu();
    el.style.transitionDuration = instant.current ? '0ms' : '';
    el.dataset.state = 'closed';
    void el.offsetHeight;
    el.dataset.state = 'open';
    const p = pillRef.current;
    if (p) {
      p.style.transition = 'none';
      p.style.transform = `translateY(${Math.max(0, selected) * step}px)`;
      p.style.opacity = '0';
      void p.offsetHeight;
      p.style.transition = '';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    if (phase === 'closed') return undefined;
    const handleViewportChange = () => positionMenu();
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [phase, positionMenu]);

  useLayoutEffect(() => {
    const p = pillRef.current;
    if (!p || phase !== 'open') return;
    if (active === null) {
      p.style.opacity = '0';
      return;
    }
    const jump = instant.current || p.style.opacity !== '1';
    p.style.transitionDuration = jump ? '0ms, 150ms' : '';
    p.style.transform = `translateY(${active * step}px)`;
    p.style.opacity = '1';
    instant.current = false;
  }, [active, phase, step]);

  useLayoutEffect(() => {
    if (phase !== 'open' || active === null) return;
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, phase]);

  const open = viaKey => {
    if (disabled) return;
    clearTimeout(closeTimer.current);
    instant.current = true;
    setActive(selected >= 0 ? selected : viaKey ? 0 : null);
    setPhase('open');
  };
  const close = mode => {
    setActive(null);
    clearTimeout(closeTimer.current);
    const el = menuRef.current;
    if (mode === 'instant' || !el) {
      setPhase('closed');
      return;
    }
    el.style.transitionDuration = '';
    el.dataset.state = 'closed';
    setPhase('closing');
    closeTimer.current = setTimeout(() => setPhase('closed'), popOut + 20);
  };
  const pick = (i, viaKey) => {
    const it = items[i];
    if (!it) {
      close('instant');
      return;
    }
    if (it.value !== current) {
      if (value === undefined) setInner(it.value);
      onChange?.(it.value, it);
      if (!viaKey && rootRef.current) rootRef.current.dataset.swap = '';
    }
    close('instant');
    triggerRef.current?.focus({ preventScroll: true });
  };

  const onTriggerKey = e => {
    const k = e.key;
    const n = items.length;
    const cur = active ?? Math.max(0, selected);
    if (phase !== 'open') {
      if (k === 'Enter' || k === ' ' || k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        open(true);
      }
      return;
    }
    const go = i => {
      e.preventDefault();
      instant.current = true;
      setActive(Math.min(n - 1, Math.max(0, i)));
    };
    if (k === 'ArrowDown' || k === 'ArrowUp') go(active === null ? cur : cur + (k === 'ArrowDown' ? 1 : -1));
    else if (k === 'Home' || k === 'End') go(k === 'Home' ? 0 : n - 1);
    else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      pick(cur, true);
    } else if (k === 'Escape' || k === 'Tab') {
      if (k === 'Escape') e.preventDefault();
      close('instant');
    } else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) go(typeaheadIndex(items, cur, k));
  };

  useEffect(() => {
    if (phase === 'closed') return undefined;
    const onDown = e => {
      const target = e.target;
      const inRoot = rootRef.current && rootRef.current.contains(target);
      const inMenu = menuRef.current && menuRef.current.contains(target);
      if (!inRoot && !inMenu) close('pop');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  useEffect(() => {
    if (disabled && phase !== 'closed') close('instant');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const rowAt = y => {
    const list = listRef.current;
    if (!scrub.current || !list) return null;
    const listTop = list.getBoundingClientRect().top;
    const i = Math.floor((y - listTop) / step);
    if (i < 0 || i >= items.length) return null;
    const option = list.querySelector(`[data-index="${i}"]`);
    const bounds = option?.getBoundingClientRect();
    return bounds && y >= bounds.top && y <= bounds.bottom ? i : null;
  };
  const onListDown = e => {
    if (scrub.current) return;
    if (e.pointerType === 'touch') {
      scrub.current = { id: e.pointerId, touch: true, startX: e.clientX, startY: e.clientY, moved: false };
      return;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    scrub.current = { id: e.pointerId };
    instant.current = true;
    setActive(rowAt(e.clientY));
  };
  const onListMove = e => {
    if (!scrub.current || scrub.current.id !== e.pointerId) return;
    if (scrub.current.touch) {
      if (Math.hypot(e.clientX - scrub.current.startX, e.clientY - scrub.current.startY) > 8) scrub.current.moved = true;
      return;
    }
    const i = rowAt(e.clientY);
    if (i !== active) setActive(i);
  };
  const onListUp = e => {
    if (!scrub.current || scrub.current.id !== e.pointerId) return;
    if (scrub.current.touch) {
      const i = e.type === 'pointerup' && !scrub.current.moved ? rowAt(e.clientY) : null;
      scrub.current = null;
      if (i !== null) pick(i, false);
      return;
    }
    const i = e.type === 'pointerup' ? rowAt(e.clientY) : null;
    scrub.current = null;
    if (i !== null) pick(i, false);
    else if (!rememberPosition) setActive(null);
  };
  const onListOver = e => {
    if (e.pointerType === 'touch' || scrub.current) return;
    const row = e.target.closest('[data-index]');
    if (!row) return;
    const i = Number(row.dataset.index);
    if (i !== active) setActive(i);
  };

  const origin = `${side === 'bottom' ? 'top' : 'bottom'} ${align}`;
  const cssVars = {
    '--gs-accent': accentColor,
    '--gs-surface': surfaceColor,
    '--gs-highlight': highlightColor,
    '--gs-text': textColor,
    '--gs-radius': `${radius}px`,
    '--gs-inner-radius': `${Math.max(3, radius - 4)}px`,
    '--gs-chip': `${S.chip}px`,
    '--gs-row': `${S.row}px`,
    '--gs-font': `${S.font}px`,
    '--gs-menu-w': `${menuWidth}px`,
    '--gs-pop': `${popDuration}ms`,
    '--gs-pop-out': `${popOut}ms`,
    '--gs-glide': `${glideDuration}ms`,
    '--gs-origin': origin
  };

  const menuNode = phase !== 'closed' ? (
    <div
      ref={menuRef}
      className={`glide-select__menu${className ? ` ${className}` : ''}`}
      data-size={size}
      data-state="open"
      data-side={side}
      data-align={align}
      style={{ ...cssVars, ...menuStyle }}
    >
      <div
        ref={listRef}
        id={`${id}-list`}
        role="listbox"
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy || undefined}
        className="glide-select__list"
        data-live={active !== null ? '' : undefined}
        onPointerOver={onListOver}
        onPointerLeave={() => {
          if (!scrub.current && !rememberPosition) setActive(null);
        }}
        onPointerDown={onListDown}
        onPointerMove={onListMove}
        onPointerUp={onListUp}
        onPointerCancel={onListUp}
        onLostPointerCapture={onListUp}
      >
        <span ref={pillRef} className="glide-select__pill" aria-hidden="true" />
        {items.map((it, i) => (
          <div
            key={it.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === selected}
            data-index={i}
            className="glide-select__option"
          >
            <span className="glide-select__name">{it.label}</span>
            {showTags && it.tag ? <span className="glide-select__tag">{it.tag}</span> : null}
            <span className="glide-select__check" data-on={i === selected ? '' : undefined} aria-hidden="true">
              <HugeiconsIcon icon={Tick02Icon} size={13} strokeWidth={2.5} />
            </span>
          </div>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      className={`glide-select${className ? ` ${className}` : ''}`}
      data-size={size}
      data-disabled={disabled ? '' : undefined}
      style={cssVars}
      onAnimationEnd={e => {
        if (e.animationName === 'gs-swap' && rootRef.current) delete rootRef.current.dataset.swap;
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={phase === 'open'}
        aria-controls={`${id}-list`}
        aria-activedescendant={active !== null ? `${id}-${active}` : undefined}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy || undefined}
        aria-describedby={describedBy || undefined}
        aria-required={required || undefined}
        aria-invalid={isInvalid || undefined}
        disabled={disabled}
        className="glide-select__trigger"
        onPointerDown={e => {
          if (e.button !== 0 || disabled) return;
          e.currentTarget.focus({ preventScroll: true });
          if (phase === 'open') close('pop');
          else open(false);
        }}
        onKeyDown={onTriggerKey}
      >
        <span className="glide-select__label" key={current} data-empty={selected < 0 ? '' : undefined}>
          {selected >= 0 ? items[selected].label : placeholder}
        </span>
        <span className="glide-select__chevron" aria-hidden="true">
          <HugeiconsIcon icon={ArrowDown01Icon} size={12} strokeWidth={2.5} />
        </span>
      </button>
      {menuNode && typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode}
    </div>
  );
}
