import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, Loader2, MessageSquareHeart, Send, X } from 'lucide-react';
import { apiFetch, ApiError, imageFileToDataUrl } from '../api/client.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';
import { FieldError, RequiredLegend, RequiredMark } from './form/FormParts.tsx';

const FEEDBACK_TYPES = [
  { value: 'bug', label: 'Bug Report' },
  { value: 'suggestion', label: 'Suggestion' },
  { value: 'feature', label: 'Feature Request' },
  { value: 'general', label: 'General Feedback' },
] as const;

const SUBJECT_MAX = 120;
const MESSAGE_MAX = 4000;

const fieldClass =
  'w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none';

/**
 * Homepage feedback form. Submissions go to POST /api/feedback, which stores them in the
 * private `feedback` table (listed in Moderator Console → Feedback) and emails the site admin.
 */
export function FeedbackSection(): React.JSX.Element {
  const { user } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [kind, setKind] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot, hidden from people
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const isBug = kind === 'bug';

  // Local preview of the chosen screenshot; the object URL is released when it changes.
  useEffect(() => {
    if (!photoFile) {
      setPhotoPreview(null);
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const { errors, validate, handleChange, fieldProps, setFieldError } = useFormValidation();

  const clearPhoto = () => {
    setPhotoFile(null);
    if (photoInputRef.current) photoInputRef.current.value = '';
  };

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file && !file.type.startsWith('image/')) {
      clearPhoto();
      setFieldError('photo', 'Please choose an image file (PNG, JPG or WebP).');
      return;
    }
    setPhotoFile(file);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!validate(e.currentTarget)) return;
    if (!kind) {
      setError('Please choose a feedback type.');
      return;
    }
    if (subject.trim().length < 3) {
      setError('Please add a subject of at least 3 characters.');
      return;
    }
    if (message.trim().length < 10) {
      setError('Please describe your feedback in at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      let photo: string | undefined;
      if (isBug) {
        if (!photoFile) {
          setFieldError('photo', 'Please attach a screenshot or photo of the bug.');
          return;
        }
        try {
          photo = await imageFileToDataUrl(photoFile);
        } catch (err) {
          setFieldError('photo', err instanceof Error ? err.message : 'This image could not be processed.');
          return;
        }
      }
      await apiFetch('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          name,
          email,
          kind,
          subject,
          message,
          website,
          photo,
          pagePath: window.location.pathname,
        }),
      });
      setSubmitted(true);
      setName('');
      setEmail('');
      setKind('');
      setSubject('');
      setMessage('');
      clearPhoto();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'We could not send your feedback. Check your connection and try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section id="feedback" aria-labelledby="feedback-heading" className="border-t border-outline-variant py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="flex flex-col gap-3">
          <span className="w-11 h-11 rounded-md bg-accent text-on-accent flex items-center justify-center">
            <MessageSquareHeart className="w-5 h-5" aria-hidden="true" />
          </span>
          <h2 id="feedback-heading" className="font-headline text-headline-md text-on-surface">
            Help Us Improve!
          </h2>
          <p className="font-body text-body-md text-on-surface-muted">
            Found a bug, have an idea, or want a new feature? PLMahanap is built by students for the PLM community,
            and every message is read by our team.
          </p>
          <p className="font-body text-body-sm text-on-surface-muted">
            Name and email are optional. Leave an email if you&rsquo;d like a reply.
          </p>
        </div>

        <div className="lg:col-span-2 bg-surface rounded-lg border border-outline-variant p-5 sm:p-6">
          {submitted ? (
            <div role="status" className="flex flex-col items-start gap-3 py-4">
              <span className="inline-flex items-center gap-2 font-headline text-headline-sm text-found">
                <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
                Thank you for your feedback!
              </span>
              <p className="font-body text-body-md text-on-surface-muted">
                Your message was sent to the PLMahanap team. We review every submission and use it to make the site
                better.
              </p>
              <button
                type="button"
                onClick={() => setSubmitted(false)}
                className="font-label text-label-lg text-primary underline underline-offset-4 hover:opacity-80"
              >
                Send another message
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} onChange={handleChange} noValidate className="flex flex-col gap-4">
              <RequiredLegend />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Name <span className="text-on-surface-muted font-normal">(optional)</span>
                  </span>
                  <input
                    type="text"
                    name="name"
                    autoComplete="name"
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={user ? `@${user.nickname}` : 'Juan Dela Cruz'}
                    className={fieldClass}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Email <span className="text-on-surface-muted font-normal">(optional)</span>
                  </span>
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    inputMode="email"
                    data-label="Email"
                    maxLength={254}
                    {...fieldProps('email')}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={fieldClass}
                  />
                  <FieldError id="email-error" message={errors.email} />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Feedback Type
                    <RequiredMark />
                  </span>
                  <select
                    name="kind"
                    data-label="Feedback type"
                    required
                    {...fieldProps('kind')}
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                    className={fieldClass}
                  >
                    <option value="" disabled>
                      Select a type…
                    </option>
                    {FEEDBACK_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <FieldError id="kind-error" message={errors.kind} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Subject
                    <RequiredMark />
                  </span>
                  <input
                    type="text"
                    name="subject"
                    required
                    {...fieldProps('subject')}
                    minLength={3}
                    maxLength={SUBJECT_MAX}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="A short summary"
                    className={fieldClass}
                  />
                  <FieldError id="subject-error" message={errors.subject} />
                </label>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Message / Description
                  <RequiredMark />
                </span>
                <textarea
                  name="message"
                  data-label="Message"
                  required
                  {...fieldProps('message', 'feedback-message-count')}
                  minLength={10}
                  maxLength={MESSAGE_MAX}
                  rows={5}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={
                    kind === 'bug'
                      ? 'What happened, what you expected, and the steps to reproduce it (page, device, browser).'
                      : 'Tell us what you think or what you would like to see.'
                  }
                  className={`${fieldClass} resize-y min-h-[120px]`}
                />
                <FieldError id="message-error" message={errors.message} />
                <span id="feedback-message-count" className="font-body text-body-sm text-on-surface-muted self-end">
                  {message.length.toLocaleString()} / {MESSAGE_MAX.toLocaleString()}
                </span>
              </label>

              {isBug && (
                <div className="flex flex-col gap-1.5">
                  <span id="feedback-photo-label" className="font-label text-label-md text-on-surface">
                    Screenshot or Photo of the Bug
                    <RequiredMark />
                  </span>
                  <label className="border border-dashed border-outline rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface-muted/40 hover:bg-surface-muted cursor-pointer transition-colors">
                    <input
                      ref={photoInputRef}
                      type="file"
                      name="photo"
                      accept="image/png,image/jpeg,image/webp,image/*"
                      required
                      data-required-message="Please attach a screenshot or photo of the bug."
                      aria-labelledby="feedback-photo-label"
                      {...fieldProps('photo', 'feedback-photo-hint')}
                      className="sr-only"
                      onChange={handlePhotoChange}
                    />
                    <div className="flex items-center gap-3 min-w-0">
                      {photoPreview ? (
                        <img
                          src={photoPreview}
                          alt="Selected screenshot preview"
                          className="w-12 h-12 rounded object-cover border border-outline-variant shrink-0"
                        />
                      ) : (
                        <span className="w-10 h-10 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center shrink-0">
                          <Camera className="w-5 h-5" aria-hidden="true" />
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="font-label text-label-md text-on-surface truncate">
                          {photoFile ? photoFile.name : 'Attach a screenshot showing the problem'}
                        </p>
                        <p id="feedback-photo-hint" className="font-body text-body-sm text-on-surface-muted">
                          PNG, JPG or WebP up to 20MB (auto-compressed)
                        </p>
                      </div>
                    </div>
                    <span className="self-start sm:self-auto px-3 py-1.5 rounded bg-surface border border-outline-variant font-label text-label-sm text-primary shrink-0">
                      {photoFile ? 'Change Photo' : 'Choose Photo'}
                    </span>
                  </label>
                  {photoFile && (
                    <button
                      type="button"
                      onClick={clearPhoto}
                      className="self-start inline-flex items-center gap-1 font-label text-label-sm text-on-surface-muted hover:text-on-surface"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      Remove photo
                    </button>
                  )}
                  <FieldError id="photo-error" message={errors.photo} />
                </div>
              )}

              {/* Honeypot: hidden from people and screen readers; bots tend to fill it. */}
              <div aria-hidden="true" className="absolute -left-[9999px] w-px h-px overflow-hidden">
                <label>
                  Website
                  <input
                    type="text"
                    name="website"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </label>
              </div>

              {error && (
                <p role="alert" className="font-body text-body-md text-lost bg-lost-container rounded px-3.5 py-2.5">
                  {error}
                </p>
              )}

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                <p className="font-body text-body-sm text-on-surface-muted">
                  Please don&rsquo;t include passwords or other sensitive personal information.
                </p>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg disabled:opacity-60 shrink-0"
                >
                  {submitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="w-4 h-4" aria-hidden="true" />
                  )}
                  {submitting ? 'Sending…' : 'Submit Feedback'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
