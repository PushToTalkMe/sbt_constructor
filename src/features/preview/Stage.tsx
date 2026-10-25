import type { MergedLook } from '@core/merge/export';
import { formatShortTime } from '@core/formats';
import { stripTags } from '@core/formats/tags';
import type { Direction } from '@core/model/types';
import s from './Stage.module.css';

export interface StageLine {
  text: string;
  dir: Direction;
  /** Language of the text: enables the hover translation. */
  lang?: string;
}

interface StageProps {
  /** One entry per track, top to bottom; empty texts are skipped. */
  parts: StageLine[];
  look: MergedLook;
  time?: number;
}

function Lines({ part, alt }: { part: StageLine; alt?: boolean }) {
  return (
    <span className={alt ? s.alt : undefined} data-tr-lang={part.lang} data-tr-text={part.lang ? part.text : undefined}>
      {part.text.split('\n').map((line, i) => {
        const italic = /<i>/i.test(line);
        return <span key={i} className={s.ln} dir={part.dir} style={italic ? { fontStyle: 'italic' } : undefined}>{stripTags(line)}</span>;
      })}
    </span>
  );
}

/**
 * Subtitles of one moment as players show them: stacked at the bottom, the first track at the top ("split"),
 * or the others in yellow ("accent"). Sized from the surrounding container (`--sub-font` overrides it).
 */
export function SubtitleLayer({ parts, look }: { parts: StageLine[]; look: MergedLook }) {
  const visible = parts.filter((p) => p.text.trim());
  const [first, ...rest] = visible;
  return look === 'split' && first ? (
    <>
      <div className={`${s.sub} ${s.top}`}><Lines part={first} /></div>
      <div className={`${s.sub} ${s.bottom}`}>{rest.map((p, i) => <Lines key={i} part={p} />)}</div>
    </>
  ) : (
    <div className={`${s.sub} ${s.bottom}`}>
      {visible.map((p, i) => <Lines key={i} part={p} alt={look === 'accent' && i > 0} />)}
    </div>
  );
}

/** A neutral "video frame" showing how merged subtitles will look on screen. */
export function Stage({ parts, look, time }: StageProps) {
  return (
    <div className={s.stage}>
      {time !== undefined && <span className={s.time}>{formatShortTime(time)}</span>}
      <span className={s.figure} style={{ left: '18%', width: '22%', height: '62%' }} />
      <span className={s.figure} style={{ right: '20%', width: '20%', height: '58%' }} />
      <SubtitleLayer parts={parts} look={look} />
    </div>
  );
}
