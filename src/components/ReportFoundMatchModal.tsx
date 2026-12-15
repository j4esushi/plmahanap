import React, { useState } from 'react';
import { Building2, Camera, MessageSquare, PackageCheck, Send, UserCheck, X } from 'lucide-react';
import { apiFetch, uploadImageFile } from '../api/client.ts';
import { DESK_LOCATIONS, getBuildingByCodeOrName } from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import { useFormValidation } from '../hooks/useFormValidation.ts';
import { FieldError, RequiredLegend, RequiredMark } from './form/FormParts.tsx';

interface ReportFoundMatchModalProps {
  open: boolean;
  item: PublicItemDTO;
  onClose: () => void;
  onSubmitted: (threadId: string) => void;
}

export function ReportFoundMatchModal({ open, item, onClose, onSubmitted }: ReportFoundMatchModalProps) {
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [custody, setCustody] = useState<'with_finder' | 'surrendered'>('with_finder');
  const [deskLocation, setDeskLocation] = useState<string>(DESK_LOCATIONS[0]);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, validate, handleChange, fieldProps } = useFormValidation();

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!validate(e.currentTarget)) return;
    if (!photoFile) {
      setError('Please attach a photo of the recovered item.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const proofPhotoUrl = await uploadImageFile(photoFile);
      const res = await apiFetch<{ threadId: string }>(`/api/items/${item.id}/found-match`, {
        method: 'POST',
        body: JSON.stringify({
          proofPhotoUrl,
          custody,
          deskLocation: custody === 'surrendered' ? deskLocation : null,
          note,
        }),
      });
      onSubmitted(res.threadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit found-match report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="found-match-title"
    >
      <div className="bg-surface rounded-xl border border-outline-variant max-w-2xl w-full overflow-hidden max-h-[92vh] overflow-y-auto">
        <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-4 bg-surface">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-md bg-accent text-on-accent flex items-center justify-center shrink-0">
              <PackageCheck className="w-5 h-5" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 id="found-match-title" className="font-headline text-headline-sm text-on-surface">
                  I Found This Item
                </h2>
                <span className="font-mono text-mono-sm px-2 py-0.5 rounded bg-lost-container text-on-lost-container">
                  {item.ticketId}
                </span>
              </div>
              <p className="font-body text-body-sm text-on-surface-muted">
                {item.title} · {item.buildingLabel || getBuildingByCodeOrName(item.building).selectLabel} · {item.landmark}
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

          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span id="match-photo-label" className="font-label text-label-md text-on-surface">
                Upload Photo of Recovered Item
                <RequiredMark />
              </span>
              <span className="px-2 py-0.5 rounded-full bg-surface-muted text-primary font-label text-label-sm">
                Required
              </span>
            </div>
            <label className="border border-dashed border-outline rounded-lg p-5 flex items-center justify-between gap-3 bg-surface-muted/40 hover:bg-surface-muted cursor-pointer transition-colors">
              <input
                type="file"
                name="photo"
                accept="image/*"
                required
                data-required-message="Please attach a photo of the item you found."
                aria-labelledby="match-photo-label"
                {...fieldProps('photo')}
                className="sr-only"
                onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}
              />
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                  <Camera className="w-5 h-5" />
                </span>
                <div>
                  <p className="font-label text-label-md text-on-surface">
                    {photoFile ? photoFile.name : 'Attach a photo of the item you found'}
                  </p>
                  <p className="font-body text-body-sm text-on-surface-muted">
                    PNG, JPG or WebP up to 20MB (auto-compressed) · Helps the owner confirm it&apos;s theirs
                  </p>
                </div>
              </div>
              <span className="px-3 py-1.5 rounded bg-surface border border-outline-variant font-label text-label-sm text-primary shrink-0">
                Choose Photo
              </span>
            </label>
            <FieldError id="photo-error" message={errors.photo} />
          </section>

          <section className="space-y-2.5">
            <span className="font-label text-label-md text-on-surface block">
              Where is the item right now?
              <RequiredMark />
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="cursor-pointer">
                <input
                  type="radio"
                  name="match_custody"
                  checked={custody === 'with_finder'}
                  onChange={() => setCustody('with_finder')}
                  className="peer sr-only"
                />
                <div className="p-3.5 rounded-lg border border-outline-variant peer-checked:border-primary peer-checked:bg-primary-container/40 flex items-start gap-3">
                  <UserCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  <div>
                    <p className="font-label text-label-lg text-on-surface">With Finder</p>
                    <p className="font-body text-body-sm text-on-surface-muted text-balance">
                      I have it and will coordinate handover in chat
                    </p>
                  </div>
                </div>
              </label>

              <label className="cursor-pointer">
                <input
                  type="radio"
                  name="match_custody"
                  checked={custody === 'surrendered'}
                  onChange={() => setCustody('surrendered')}
                  className="peer sr-only"
                />
                <div className="p-3.5 rounded-lg border border-outline-variant peer-checked:border-primary peer-checked:bg-primary-container/40 flex items-start gap-3">
                  <Building2 className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  <div>
                    <p className="font-label text-label-lg text-on-surface">Surrendered to Lost &amp; Found Desk</p>
                    <p className="font-body text-body-sm text-on-surface-muted text-balance">
                      Turned over to the Campus Lost &amp; Found Desk
                    </p>
                  </div>
                </div>
              </label>
            </div>

            {custody === 'surrendered' && (
              <div className="pt-1">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Campus Drop-off Point
                    <RequiredMark />
                  </span>
                  <select
                    name="deskLocation"
                    required
                    value={deskLocation}
                    onChange={(e) => setDeskLocation(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface"
                  >
                    {DESK_LOCATIONS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </section>

          <section className="space-y-1.5">
            <label className="flex flex-col gap-1.5">
              <span className="font-label text-label-md text-on-surface">
                Note to Owner <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
              </span>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g., Found under the desk in GK Room 304 after the 1:00 PM class."
                className="w-full p-3 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </label>
          </section>

          <footer className="pt-3 border-t border-outline-variant flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="font-body text-body-sm text-on-surface-muted flex items-center gap-1.5">
              <MessageSquare className="w-4 h-4 text-primary shrink-0" />
              <span>Submitting notifies the owner and opens direct chat.</span>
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
                <Send className="w-4 h-4 shrink-0" />
                <span>{submitting ? 'Submitting...' : 'Submit & Message Owner'}</span>
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
}
