import { useEffect } from 'react';
import { create } from 'zustand';
import { Button, Icon } from './index';
import s from './Confirm.module.css';

export type Answer = 'ok' | 'alt' | 'cancel';

export interface Question {
  title: string;
  text: string;
  /** The main answer (primary button, Enter). */
  ok: string;
  /** A second answer, e.g. "Don't save". */
  alt?: string;
  cancel: string;
}

const useQuestion = create<{ q: (Question & { answer(a: Answer): void }) | null }>(() => ({ q: null }));

/** Asks the user in a small dialog; resolves with the button pressed (Escape or a click outside = cancel). */
export function ask(q: Question): Promise<Answer> {
  return new Promise((resolve) => {
    useQuestion.getState().q?.answer('cancel');
    useQuestion.setState({ q: { ...q, answer: (a) => { useQuestion.setState({ q: null }); resolve(a); } } });
  });
}

/** Place once in the app: shows the current question. */
export function ConfirmHost() {
  const q = useQuestion((st) => st.q);
  useEffect(() => {
    if (!q) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') q.answer('cancel'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [q]);
  if (!q) return null;
  return (
    <div className={s.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) q.answer('cancel'); }}>
      <div className={s.dialog} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-text">
        <div className={s.head}><Icon name="alertCircle" /><h2 id="confirm-title">{q.title}</h2></div>
        <p id="confirm-text" className={s.text}>{q.text}</p>
        <div className={s.actions}>
          {q.alt && <Button variant="ghost" className={s.alt} onClick={() => q.answer('alt')}>{q.alt}</Button>}
          <div className="grow" />
          <Button variant="ghost" onClick={() => q.answer('cancel')}>{q.cancel}</Button>
          <Button variant="primary" autoFocus onClick={() => q.answer('ok')}>{q.ok}</Button>
        </div>
      </div>
    </div>
  );
}
