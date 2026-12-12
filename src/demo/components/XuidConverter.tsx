import { useState } from 'react';
import { Copy } from 'lucide-react';
import { convertXuid, type XuidFormat } from '../utils/xuid.ts';
import { ConnectedExpandable } from './ConnectedExpandable.tsx';

interface XuidConverterProps {
  onCopy: (value: string, label: string) => void | Promise<void>;
}

export function XuidConverter({ onCopy }: XuidConverterProps) {
  const [format, setFormat] = useState<XuidFormat>('decimal');
  const [input, setInput] = useState('');
  const result = input.trim() ? convertXuid(input, format) : null;

  return (
    <ConnectedExpandable
      tone="nested"
      preserveState
      className="mt-1"
      header={
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F3EEFC]">Local XUID Converter</span>
          <span className="font-mono text-[11px] text-[#8D83A6]">Decimal ↔ Hexadecimal</span>
        </div>
      }
    >
      <div className="xuid-converter__body !p-0">
        <p className="xuid-converter__note">
          Runs locally in the browser. Format validation only — does not query Xbox Live or verify player ownership.
        </p>
        <div className="xuid-converter__input-grid">
          <label className="nether-field" htmlFor="xuid-converter-format">
            <span>Input format</span>
            <select
              id="xuid-converter-format"
              className="nether-input"
              value={format}
              onChange={(event) => setFormat(event.target.value as XuidFormat)}
            >
              <option value="decimal">Decimal</option>
              <option value="hexadecimal">Hexadecimal</option>
            </select>
          </label>
          <label className="nether-field" htmlFor="xuid-converter-input">
            <span>Value</span>
            <input
              id="xuid-converter-input"
              className="nether-input font-mono"
              type="text"
              inputMode={format === 'decimal' ? 'numeric' : 'text'}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={64}
              placeholder={format === 'decimal' ? 'e.g. 2535412894129841' : 'e.g. 0x000901F81234ABCD'}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              aria-describedby="xuid-converter-help"
              aria-invalid={result?.valid === false}
            />
          </label>
        </div>
        <p id="xuid-converter-help" className="xuid-converter__note">
          Validates non-zero 64-bit unsigned integer bounds.
        </p>
        {result?.valid ? (
          <div className="xuid-converter__results" aria-live="polite">
            <div className="xuid-converter__result !bg-[#15111F]">
              <span>Decimal</span>
              <code>{result.representations.decimal}</code>
              <button
                type="button"
                className="icon-button"
                aria-label="Copy decimal XUID"
                onClick={() => { void onCopy(result.representations.decimal, 'Decimal XUID'); }}
              >
                <Copy size={14} />
              </button>
            </div>
            <div className="xuid-converter__result !bg-[#15111F]">
              <span>Hexadecimal</span>
              <code>{result.representations.hexadecimal}</code>
              <button
                type="button"
                className="icon-button"
                aria-label="Copy hexadecimal XUID"
                onClick={() => { void onCopy(result.representations.hexadecimal, 'Hex XUID'); }}
              >
                <Copy size={14} />
              </button>
            </div>
          </div>
        ) : result ? (
          <p className="inline-error" role="alert">{result.error}</p>
        ) : null}
      </div>
    </ConnectedExpandable>
  );
}
