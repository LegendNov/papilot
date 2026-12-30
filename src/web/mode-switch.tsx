import { Icon } from './icons.tsx';
import { t } from './i18n.ts';

// PDF, Uncommitted or the rendered visual editor: the manuscript as it is (for
// reading and annotating), everything not yet committed shown in place on the
// full PDF, or editable typeset pages that write back to LaTeX. Not "Changes",
// which the Git panel calls its file list.
export type PdfMode = 'pdf' | 'changes';
export function ModeSwitch({ mode, onMode, visual }: {
  mode: PdfMode;
  onMode: (mode: PdfMode) => void;
  visual?: { active: boolean; disabled?: boolean; onToggle: () => void };
}) {
  return <div className="pdf-modes" role="group" aria-label={t('Show')}>
    <button type="button" aria-label="PDF" title="PDF" aria-pressed={mode === 'pdf' && !visual?.active} onClick={() => onMode('pdf')}><Icon name="paper" size={15}/><span>PDF</span></button>
    {visual && <button type="button" aria-label={t('Visual editor')} aria-pressed={visual.active} disabled={visual.disabled} title={t('Visual editor')} onClick={visual.onToggle}><Icon name="heading" size={15}/><span>{t('Visual editor')}</span></button>}
    <button type="button" aria-label={t('Uncommitted')} aria-pressed={mode === 'changes' && !visual?.active} title={t('Everything in the paper folder since the last commit, yours or from applied tasks. Revert single changes or commit them all.')} onClick={() => onMode('changes')}><Icon name="diff" size={15}/><span>{t('Uncommitted')}</span></button>
  </div>;
}

export interface PageLayout { continuous: boolean; paired: boolean }

export function PageLayoutButtons({ layout, compare, onChange }: {
  layout: PageLayout; compare: boolean; onChange: (next: PageLayout) => void;
}) {
  const paired = compare || layout.paired;
  const continuousLabel = t('Continuous scrolling');
  const singleLabel = t('Single page');
  const doubleLabel = compare ? t('Before and after') : t('Two pages');
  return <div className="pdf-modes page-layout" role="group" aria-label={t('Page layout')}>
    <button type="button" title={continuousLabel} aria-label={continuousLabel} aria-pressed={layout.continuous}
      onClick={() => onChange({ ...layout, continuous: !layout.continuous })}><Icon name="continuousPages" size={16}/></button>
    <button type="button" title={singleLabel} aria-label={singleLabel} aria-pressed={!paired} disabled={compare}
      onClick={() => onChange({ ...layout, paired: false })}><Icon name="singlePage" size={16}/></button>
    <button type="button" title={doubleLabel} aria-label={doubleLabel} aria-pressed={paired} disabled={compare}
      onClick={() => onChange({ ...layout, paired: true })}><Icon name="pairedPages" size={16}/></button>
  </div>;
}
