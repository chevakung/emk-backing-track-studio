import { useEffect, useRef, useState } from 'react';
import { planChordAnalysis, type AnalysisMode } from '../lib/sqlite';
import type { ChordRecord } from '../types';

interface Props {
  title: string;
  current: ChordRecord[];
  generated: ChordRecord[];
  detailed: boolean;
  onDetail: (enabled: boolean) => void;
  onCancel: () => void;
  onApply: (mode: AnalysisMode) => void;
}

export function ChordAnalysisDialog({ title, current, generated, detailed, onDetail, onCancel, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<AnalysisMode>('keep');
  const { protectedRows, inserts } = planChordAnalysis(current, generated, mode);
  const manual = protectedRows.filter(c => c.source === 'manual').length;
  const imported = protectedRows.length - manual;
  const keep = mode === 'keep';
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} className="import-dialog confirm-dialog chord-analysis"
      aria-labelledby="analysis-title" onCancel={onCancel}>
      <b id="analysis-title">วิเคราะห์คอร์ดใหม่</b>
      <span className="analysis-song">{title}</span>
      <span>คอร์ดเดิม {current.length} ตัว · แก้เอง {manual} · นำเข้า {imported}</span>
      <label>
        <input type="radio" name="analysis-mode" value="keep" checked={keep} onChange={() => setMode('keep')} />
        เก็บคอร์ดที่แก้เองและนำเข้าไว้
      </label>
      <label>
        <input type="radio" name="analysis-mode" value="all" checked={!keep} onChange={() => setMode('all')} />
        วิเคราะห์ใหม่ทั้งหมด
      </label>
      <label>
        <input type="checkbox" checked={detailed} onChange={e => onDetail(e.target.checked)} />
        แบบละเอียด · รวมคอร์ดสั้นและคอร์ดเสริม
      </label>
      <span role="status" className={keep ? '' : 'analysis-warning'}>
        {keep
          ? `ใช้คอร์ดอัตโนมัติชุดใหม่ ${inserts.length} ตัว และเก็บคอร์ดของคุณ ${protectedRows.length} ตัวไว้ที่ตำแหน่งเดิม`
          : `คอร์ดเดิมทั้งหมด รวมถึงคอร์ดของคุณ ${protectedRows.length} ตัว จะถูกลบและแทนที่ด้วยคอร์ดใหม่ ${inserts.length} ตัว`}
      </span>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onCancel}>ยกเลิก</button>
        <button type="button" className={keep ? 'btn primary' : 'btn danger'} onClick={() => onApply(mode)}>
          {keep ? 'บันทึกผล' : 'แทนที่ทั้งหมด'}
        </button>
      </div>
    </dialog>
  );
}
