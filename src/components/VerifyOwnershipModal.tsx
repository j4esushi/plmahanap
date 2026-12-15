import React, { useState } from 'react';
import { ImagePlus, Lock, MessageSquare, ShieldAlert, ShieldCheck, Unlock, X } from 'lucide-react';
import { apiFetch, uploadImageFile } from '../api/client.ts';
import { getBuildingByCodeOrName, getDisplayFloor } from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import { useFormValidation } from '../hooks/useFormValidation.ts';
import { FieldError, RequiredLegend, RequiredMark } from './form/FormParts.tsx';

interface VerifyOwnershipModalProps {
  open: boolean;
  item: PublicItemDTO;
  onClose: () => void;
  onSubmitted: (threadId: string) => void;
}

export function VerifyOwnershipModal({ open, item, onClose, onSubmitted }: VerifyOwnershipModalProps) {
  const [answer, setAnswer] = useState('');
  const [check1, setCheck1] = useState(false);
  const [check2, setCheck2] = useState(true);
  const [check3, setCheck3] = useState(false);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, validate, handleChange, fieldProps } = useFormValidation();

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!validate(e.currentTarget)) return;
    setSubmitting(true);
    try {
      let proofPhotoUrl: string | null = null;
      if (proofFile) {
        proofPhotoUrl = await uploadImageFile(proofFile);
      }
      const res = await apiFetch<{ threadId: string }>(`/api/items/${item.id}/claim`, {
        method: 'POST',
        body: JSON.stringify({
          securityAnswer: answer,
          checklistMarksOwn: check1,
          checklistVerifiedEmail: check2,
          checklistTruthful: check3,
          proofPhotoUrl,
        }),
      });
      onSubmitted(res.threadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit verification claim.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="verify-modal-title"
    >
      <div className="bg-surface rounded-xl border border-outline-variant max-w-2xl w-full overflow-hidden max-h-[92vh] overflow-y-auto">
        <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-4 bg-surface">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-md bg-brand text-on-brand flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-accent" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="verify-modal-title" className="font-headline text-headline-sm text-on-surface">
                  Verify Item Ownership
                </h2>
                <span className="font-mono text-mono-sm px-2 py-0.5 rounded bg-surface-muted text-on-surface-muted whitespace-nowrap shrink-0">
                  {item.ticketId}
                </span>
              </div>
              <p className="font-body text-body-sm text-on-surface-muted">
                {item.title} · {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel}
                {getDisplayFloor(item.building, item.floor) ? `, ${getDisplayFloor(item.building, item.floor)}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <form onSubmit={handleSubmit} onChange={handleChange} noValidate className="p-6 space-y-5">
          <RequiredLegend />
          {error && (
            <div role="alert" className="rounded-lg border border-lost/30 bg-lost-container px-4 py-2.5 text-body-sm text-on-lost-container font-medium">
              {error}
            </div>
          )}

          <div className="rounded-lg border border-primary/20 bg-primary-container/50 px-4 py-2.5 flex items-center gap-2.5">
            <ShieldAlert className="w-4 h-4 text-primary shrink-0" />
            <p className="font-label text-label-md text-primary">
              1 verification attempt per item to prevent unauthorized claims.
            </p>
          </div>

          <section className="rounded-lg border border-accent/40 bg-accent-container/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-label text-label-md text-on-accent-container flex items-center gap-1.5">
                <Lock className="w-4 h-4" />
                Finder&apos;s Security Question
                <RequiredMark />
              </span>
              <span className="px-2 py-0.5 rounded-full bg-surface text-primary font-label text-label-sm">Required</span>
            </div>
            <p id="security-question-text" className="font-title text-title-md text-on-surface">
              &ldquo;{item.securityQuestion || 'Describe an identifying detail not visible in the public photo.'}&rdquo;
            </p>
            <textarea
              name="securityAnswer"
              data-label="Your answer"
              aria-label="Your answer to the finder's security question"
              required
              minLength={3}
              maxLength={1000}
              rows={2}
              {...fieldProps('securityAnswer', 'security-question-text')}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="e.g., It has a PLM Computer Science Society sticker near the base and my initials 'MCS' under the cap."
              className="w-full p-3 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
            <FieldError id="securityAnswer-error" message={errors.securityAnswer} />
          </section>

          <section className="space-y-2.5">
            <span className="font-label text-label-md text-on-surface block">
              Proof-of-Ownership Checklist
              <RequiredMark />
            </span>
            <div className="space-y-2 bg-surface-muted/60 rounded-lg p-4 border border-outline-variant">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="ownershipChecklist"
                  data-required-message="Please tick all three checklist statements to submit your claim."
                  checked={check1}
                  onChange={(e) => setCheck1(e.target.checked)}
                  required
                  {...fieldProps('ownershipChecklist')}
                  className="mt-0.5 rounded border-outline text-primary focus:ring-primary"
                />
                <span className="font-body text-body-md text-on-surface">
                  I can describe specific scratches, stickers, or contents not shown in the public photo.
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="ownershipChecklist"
                  data-required-message="Please tick all three checklist statements to submit your claim."
                  checked={check2}
                  onChange={(e) => setCheck2(e.target.checked)}
                  required
                  {...fieldProps('ownershipChecklist')}
                  className="mt-0.5 rounded border-outline text-primary focus:ring-primary"
                />
                <span className="font-body text-body-md text-on-surface">
                  I am signed in with my own verified PLMahanap account.
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="ownershipChecklist"
                  data-required-message="Please tick all three checklist statements to submit your claim."
                  checked={check3}
                  onChange={(e) => setCheck3(e.target.checked)}
                  required
                  {...fieldProps('ownershipChecklist')}
                  className="mt-0.5 rounded border-outline text-primary focus:ring-primary"
                />
                <span className="font-body text-body-md text-on-surface">
                  I confirm this item belongs to me and understand false claims may be reported to Platform Moderators.
                </span>
              </label>
            </div>
            <FieldError id="ownershipChecklist-error" message={errors.ownershipChecklist} />
          </section>

          <section className="space-y-1.5">
            <span className="font-label text-label-md text-on-surface block">
              Photo Proof (e.g., old photo with item or receipt){' '}
              <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
            </span>
            <label className="border border-dashed border-outline rounded-lg p-4 flex items-center justify-between gap-3 bg-surface-muted/40 hover:bg-surface-muted cursor-pointer transition-colors">
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
              />
              <div className="flex items-center gap-3">
                <span className="w-9 h-9 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                  <ImagePlus className="w-4 h-4" />
                </span>
                <div>
                  <p className="font-label text-label-md text-on-surface">
                    {proofFile ? proofFile.name : 'Attach supporting photo'}
                  </p>
                  <p className="font-body text-body-sm text-on-surface-muted">
                    PNG, JPG or WebP up to 20MB (auto-compressed) · Visible only to the finder
                  </p>
                </div>
              </div>
              <span className="px-3 py-1.5 rounded bg-surface border border-outline-variant font-label text-label-sm text-primary">
                Browse
              </span>
            </label>
          </section>

          <footer className="pt-3 border-t border-outline-variant flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
              <MessageSquare className="w-4 h-4 text-primary shrink-0" />
              <span>Submitting unlocks direct owner ↔ finder chat.</span>
            </p>
            <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded border border-outline-variant font-label text-label-lg text-on-surface hover:bg-surface-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg whitespace-nowrap disabled:opacity-60"
              >
                <Unlock className="w-4 h-4 shrink-0" />
                <span>{submitting ? 'Submitting...' : 'Submit & Unlock Chat'}</span>
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
}
