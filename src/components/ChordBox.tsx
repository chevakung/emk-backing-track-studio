import { X } from 'lucide-react';
import { gripFor } from '../lib/guitar';

export function ChordBox({ shape, close }: { shape: string; close: () => void }) {
  const grip = gripFor(shape);
  const x = (i: number) => 29 + i * 21;
  const y = (fret: number) => 37 + (fret - (grip?.first ?? 1)) * 23;
  return (
    <aside className="chord-box" aria-label={`วิธีจับคอร์ด ${shape}`}>
      <strong>{shape}</strong>
      <button type="button" aria-label="ปิดรูปจับคอร์ด" onClick={close}><X size={17} /></button>
      {!grip ? <span>ยังไม่มีรูปจับคอร์ดนี้</span> : (
        <svg className="guitar-grid" viewBox="0 0 156 130" role="img" aria-label={grip.frets.map((f, i) =>
          `สาย ${6-i} ${f < 0 ? 'ไม่เล่น' : f === 0 ? 'เปิด' : 'เฟรต ' + f + ' นิ้ว ' + grip.fingers[i]}`).join(' · ')}>
          <title>ซ้ายไปขวา สาย 6 ถึง 1 · X ไม่เล่น · O สายเปิด · เลข 1 ถึง 4 คือนิ้วชี้ถึงนิ้วก้อย</title>
          {grip.first > 1 && <text x="11" y="42" textAnchor="middle" fill="currentColor" fontSize="14">{grip.first}</text>}
          {[0,1,2,3,4].map(n => <path key={n} d={`M29 ${25+n*23}h105`} stroke="currentColor"
            strokeWidth={n === 0 && grip.first === 1 ? 4 : 1.2} />)}
          {grip.frets.map((f,i) => <g key={i}>
            <path d={`M${x(i)} 25v92`} stroke="currentColor" strokeWidth={1.7-i*.14} />
            {f <= 0 && <text x={x(i)} y="16" textAnchor="middle" fontSize="14" fontWeight="700" fill="currentColor">{f < 0 ? 'X' : 'O'}</text>}
          </g>)}
          {grip.contacts.map(({finger, low, high, fret}) =>
            <g key={finger}>
              <path stroke="var(--primary)" strokeWidth="19" strokeLinecap="round" d={`M${x(low)} ${y(fret)}H${x(high)}`} />
              <circle r="9.5" cx={x(low)} cy={y(fret)} fill="var(--primary)" />
              <text x={(x(low)+x(high))/2} y={y(fret)+5} textAnchor="middle" fontSize="14" fontWeight="800" fill="white">{finger}</text>
            </g>)}
        </svg>
      )}
    </aside>
  );
}
