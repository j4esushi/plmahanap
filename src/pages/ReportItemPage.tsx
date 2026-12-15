import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  EyeOff,
  IdCard,
  Map as MapIcon,
  MapPin,
  PackagePlus,
  Send,
  ShieldAlert,
  UploadCloud,
  UserCheck,
} from 'lucide-react';
import { apiFetch, uploadImageFile } from '../api/client.ts';
import { MapPinModal, type MapPinSelection } from '../components/MapPinModal.tsx';
import { PortalNavbar } from '../components/PortalNavbar.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useRouter } from '../context/RouterContext.tsx';
import {
  CATEGORY_OTHER_MAX,
  CATEGORY_OTHER_MIN,
  DESK_LOCATIONS,
  ITEM_CATEGORIES,
  OTHER_CATEGORY,
  PLM_BUILDINGS,
  LANDMARK_MAX,
  LANDMARK_MIN,
  OTHER_SPOT_CODE,
  findBuilding,
  getDistinctLandmark,
  getFloorOptions,
  hasExactPin,
  ITEM_TITLE_MAX,
  ITEM_TITLE_MIN,
} from '../shared/domain.ts';
import type { PublicItemDTO } from '../shared/filters.ts';
import { maskPrintedIdName } from '../shared/masking.ts';
import { CharCounter, FieldError, RequiredLegend, RequiredMark } from '../components/form/FormParts.tsx';
import { useFormValidation } from '../hooks/useFormValidation.ts';

function toLocalDateTimeInput(iso?: string): string {
  const parsed = iso ? new Date(iso) : new Date();
  const d = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ReportItemPage() {
  const { user } = useAuth();
  const { navigate, getParam } = useRouter();

  const editId = getParam('edit');
  const queryType = getParam('type') === 'found' ? 'found' : 'lost';
  const prefillQuery = getParam('q') || '';

  const [reportType, setReportType] = useState<'lost' | 'found'>(queryType);
  const [title, setTitle] = useState(prefillQuery.slice(0, ITEM_TITLE_MAX));
  // A report posted before the 50-character limit keeps its title until the owner changes it.
  const [legacyTitle, setLegacyTitle] = useState<string | null>(null);
  const [titleLimitNotice, setTitleLimitNotice] = useState(false);
  const { errors, validate, handleChange, fieldProps } = useFormValidation();
  const [category, setCategory] = useState<string>('Electronics');
  const [categoryOther, setCategoryOther] = useState('');
  const [idPrintedName, setIdPrintedName] = useState('');
  // No location is pre-selected: the reporter must choose where the item was lost or found.
  const [pinState, setPinState] = useState<MapPinSelection>({
    building: '',
    floor: null,
    landmark: '',
    pinX: 50,
    pinY: 50,
    isMultiStory: false,
  });
  const [eventAt, setEventAt] = useState(() => toLocalDateTimeInput());
  const [description, setDescription] = useState('');
  const [distinguishingDetails, setDistinguishingDetails] = useState('');
  const [custody, setCustody] = useState<'with_finder' | 'surrendered'>('with_finder');
  const [deskLocation, setDeskLocation] = useState<string>(DESK_LOCATIONS[0]);
  const [securityQuestion, setSecurityQuestion] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [isPrivacyBlurred, setIsPrivacyBlurred] = useState(true);

  const [mapModalOpen, setMapModalOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(Boolean(editId));
  const [error, setError] = useState<string | null>(null);
  const [submittedTicket, setSubmittedTicket] = useState<string | null>(null);

  useEffect(() => {
    if (!editId) return;
    let cancelled = false;
    setLoadingEdit(true);
    setError(null);
    apiFetch<{ item: PublicItemDTO }>(`/api/items/${encodeURIComponent(editId)}`)
      .then((res) => {
        if (cancelled) return;
        const it = res.item;
        if (user && it.userId !== user.id && user.role !== 'moderator') {
          setError('Only the report author can edit this post.');
        } else if (
          it.status === 'claim_approved' ||
          it.status === 'returned' ||
          it.status === 'closed' ||
          it.status === 'archived'
        ) {
          setError('This report is currently locked or closed and cannot be edited.');
        }
        setReportType(it.type);
        setTitle(it.title);
        setLegacyTitle(it.title.length > ITEM_TITLE_MAX ? it.title : null);
        setCategory(it.category);
        setCategoryOther(it.categoryOther || '');
        const b = findBuilding(it.building);
        const floors = b ? getFloorOptions(b) : [];
        setPinState({
          building: b?.code ?? '',
          floor: it.floor && floors.includes(it.floor) ? it.floor : null,
          landmark: getDistinctLandmark(it.building, it.landmark),
          pinX: b ? it.pinX : 50,
          pinY: b ? it.pinY : 50,
          isMultiStory: floors.length > 0,
        });
        setEventAt(toLocalDateTimeInput(it.eventAt));
        setDescription(it.description);
        setDistinguishingDetails(it.distinguishingDetails || '');
        if (it.custody === 'surrendered' || it.custody === 'with_finder') {
          setCustody(it.custody);
        }
        if (it.deskLocation) setDeskLocation(it.deskLocation);
        if (it.securityQuestion) setSecurityQuestion(it.securityQuestion);
        setPhotoUrl(it.photoUrl);
        setIsPrivacyBlurred(it.isPrivacyBlurred);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load item for editing.');
      })
      .finally(() => {
        if (!cancelled) setLoadingEdit(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editId, user]);

  const handleBuildingSelect = (code: string) => {
    const b = findBuilding(code);
    if (!b) {
      setPinState((prev) => ({ ...prev, building: '', floor: null, isMultiStory: false }));
      return;
    }
    // Move the marker to the chosen location so the dropdown and map always agree.
    setPinState((prev) => ({
      building: b.code,
      floor: prev.building === b.code ? prev.floor : null,
      landmark: prev.building === b.code ? prev.landmark : '',
      pinX: b.pinX,
      pinY: b.pinY,
      isMultiStory: getFloorOptions(b).length > 0,
    }));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploadingPhoto(true);
    try {
      const url = await uploadImageFile(file);
      setPhotoUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      navigate('/login');
      return;
    }
    setError(null);
    const titleTooLong = title.trim().length > ITEM_TITLE_MAX && title !== legacyTitle;
    if (
      !validate(e.currentTarget as HTMLFormElement, {
        title: titleTooLong ? `Item name can be at most ${ITEM_TITLE_MAX} characters.` : null,
      })
    ) {
      setError('Please fix the highlighted fields below.');
      return;
    }
    if (!findBuilding(pinState.building)) {
      setError('Please choose the campus location where the item was lost or found.');
      return;
    }
    if (
      pinState.building === OTHER_SPOT_CODE &&
      (pinState.landmark.trim().length < LANDMARK_MIN || pinState.landmark.trim().length > LANDMARK_MAX)
    ) {
      setError('Please type a landmark or what is nearby so others can find the spot.');
      return;
    }
    const trimmedCategoryOther = categoryOther.trim().replace(/\s+/g, ' ');
    if (
      category === OTHER_CATEGORY &&
      (trimmedCategoryOther.length < CATEGORY_OTHER_MIN || trimmedCategoryOther.length > CATEGORY_OTHER_MAX)
    ) {
      setError(`Please specify the item category (${CATEGORY_OTHER_MIN}–${CATEGORY_OTHER_MAX} characters).`);
      return;
    }
    const categoryOtherPayload = category === OTHER_CATEGORY ? trimmedCategoryOther : null;
    setSubmitting(true);
    const parsedEventMs = Date.parse(eventAt);
    const safeEventAt = Number.isNaN(parsedEventMs) ? new Date().toISOString() : new Date(parsedEventMs).toISOString();
    try {
      if (editId) {
        const res = await apiFetch<{ ok: boolean; item: PublicItemDTO }>(
          `/api/items/${encodeURIComponent(editId)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              title: title.trim(),
              category,
              categoryOther: categoryOtherPayload,
              building: pinState.building,
              floor: pinState.floor,
              landmark: pinState.landmark,
              pinX: pinState.pinX,
              pinY: pinState.pinY,
              eventAt: safeEventAt,
              description: description.trim(),
              distinguishingDetails: reportType === 'lost' ? distinguishingDetails.trim() : null,
              custody: reportType === 'found' ? custody : null,
              deskLocation: reportType === 'found' && custody === 'surrendered' ? deskLocation : null,
              idPrintedName:
                reportType === 'found' && category === 'IDs & Cards' && idPrintedName.trim()
                  ? idPrintedName.trim()
                  : undefined,
              securityQuestion:
                reportType === 'found' && custody === 'with_finder' ? securityQuestion.trim() || undefined : null,
              photoUrl,
              isPrivacyBlurred,
            }),
          }
        );
        setSubmittedTicket(res.item.ticketId);
      } else {
        const res = await apiFetch<{ ok: boolean; item: PublicItemDTO }>('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            type: reportType,
            title: title.trim(),
            category,
            categoryOther: categoryOtherPayload,
            building: pinState.building,
            floor: pinState.floor,
            landmark: pinState.landmark,
            pinX: pinState.pinX,
            pinY: pinState.pinY,
            eventAt: safeEventAt,
            description: description.trim(),
            distinguishingDetails: reportType === 'lost' ? distinguishingDetails.trim() : null,
            custody: reportType === 'found' ? custody : null,
            deskLocation: reportType === 'found' && custody === 'surrendered' ? deskLocation : null,
            idPrintedName: reportType === 'found' && category === 'IDs & Cards' ? idPrintedName.trim() : null,
            securityQuestion:
              reportType === 'found' && custody === 'with_finder' ? securityQuestion.trim() : null,
            photoUrl,
            isPrivacyBlurred,
          }),
        });
        setSubmittedTicket(res.item.ticketId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish item report.');
    } finally {
      setSubmitting(false);
    }
  };

  const isFound = reportType === 'found';
  const showIdNameField = isFound && category === 'IDs & Cards';
  const pinnedBuilding = findBuilding(pinState.building);
  const isOtherSpot = pinState.building === OTHER_SPOT_CODE;
  const pinnedLabelText = pinnedBuilding
    ? [
        isOtherSpot ? 'Other spot on campus' : pinnedBuilding.name,
        pinState.floor,
        pinState.landmark,
        isOtherSpot && !hasExactPin(pinState) ? 'no map pin' : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'No location chosen yet';

  return (
    <div className="min-h-screen flex flex-col bg-background text-on-surface font-body antialiased">
      <PortalNavbar />

      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-muted">
              <span>Browse</span>
              <span>/</span>
              <span className="text-on-surface font-medium">{editId ? 'Edit Report' : 'Report Item'}</span>
            </nav>
            <h1 className="font-headline text-headline-sm text-on-surface mt-0.5">
              {editId ? 'Update Item Report' : 'Report an Item'}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => navigate('/browse')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-outline-variant bg-surface text-on-surface hover:bg-surface-muted font-label text-label-md self-start sm:self-center"
          >
            Cancel
          </button>
        </header>

        <main className="flex-1 w-full">
          {loadingEdit ? (
            <div className="bg-surface rounded-xl border border-outline-variant p-8 text-center font-body text-body-md text-on-surface-muted">
              Loading report details...
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              onChange={handleChange}
              noValidate
              className="bg-surface rounded-xl border border-outline-variant p-6 sm:p-8 space-y-6"
            >
              <div className="space-y-1">
                <h2 className="font-headline text-headline-md text-on-surface">Item report details</h2>
                <p className="font-body text-body-md text-on-surface-muted">
                  Provide accurate details so the PLM community can identify and return the item.
                </p>
                <RequiredLegend />
              </div>

              {error && (
                <div role="alert" className="px-4 py-3 rounded-lg bg-lost-container text-on-lost-container font-body text-body-sm">
                  {error}
                </div>
              )}

              {/* Lost or Found Selection */}
              <div className="space-y-2">
                <span className="font-label text-label-md text-on-surface block">
                  Report Type
                  <RequiredMark />
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className={editId ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}>
                    <input
                      type="radio"
                      name="report_type"
                      value="lost"
                      disabled={Boolean(editId)}
                      checked={reportType === 'lost'}
                      onChange={() => setReportType('lost')}
                      className="peer sr-only"
                    />
                    <div className="p-4 rounded-lg border-2 border-outline-variant peer-checked:border-lost peer-checked:bg-lost-container/40 flex items-center gap-3 transition-colors">
                      <span className="w-10 h-10 rounded-full bg-lost-container text-on-lost-container flex items-center justify-center">
                        <AlertCircle className="w-5 h-5" aria-hidden="true" />
                      </span>
                      <div>
                        <p className="font-title text-title-md text-on-surface">I Lost an Item</p>
                        <p className="font-body text-body-sm text-on-surface-muted">Looking for my missing belonging</p>
                      </div>
                    </div>
                  </label>
                  <label className={editId ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}>
                    <input
                      type="radio"
                      name="report_type"
                      value="found"
                      disabled={Boolean(editId)}
                      checked={reportType === 'found'}
                      onChange={() => setReportType('found')}
                      className="peer sr-only"
                    />
                    <div className="p-4 rounded-lg border-2 border-outline-variant peer-checked:border-found peer-checked:bg-found-container/40 flex items-center gap-3 transition-colors">
                      <span className="w-10 h-10 rounded-full bg-found-container text-on-found-container flex items-center justify-center">
                        <PackagePlus className="w-5 h-5" aria-hidden="true" />
                      </span>
                      <div>
                        <p className="font-title text-title-md text-on-surface">I Found an Item</p>
                        <p className="font-body text-body-sm text-on-surface-muted">Reporting an item found on campus</p>
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="item-title" className="font-label text-label-md text-on-surface">
                      Item Name
                      <RequiredMark />
                    </label>
                    <CharCounter id="item-title-count" length={title.length} max={ITEM_TITLE_MAX} />
                  </div>
                  <input
                    id="item-title"
                    name="title"
                    type="text"
                    required
                    minLength={ITEM_TITLE_MIN}
                    data-label="Item name"
                    value={title}
                    onChange={(e) => {
                      const next = e.target.value;
                      // Typed or pasted text past the limit is cut off at 50 characters (handled here rather than
                      // with maxLength so we can tell the user why). A longer title saved before the limit only shrinks.
                      const limit = Math.max(ITEM_TITLE_MAX, Math.min(next.length, title.length));
                      const clamped = next.length > limit ? next.slice(0, limit) : next;
                      setTitleLimitNotice(clamped.length < next.length);
                      setTitle(clamped);
                    }}
                    placeholder="e.g., Blue Hydro Flask 32oz"
                    {...fieldProps('title', 'item-title-count item-title-help')}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                  <FieldError id="title-error" message={errors.title} />
                  {!errors.title && (titleLimitNotice || (legacyTitle && title.length > ITEM_TITLE_MAX)) ? (
                    <p id="item-title-help" className="font-body text-body-sm text-danger">
                      {titleLimitNotice
                        ? `Item name is limited to ${ITEM_TITLE_MAX} characters, so the extra text was not added.`
                        : `This name is longer than the ${ITEM_TITLE_MAX}-character limit. You can keep it, but a changed name must be ${ITEM_TITLE_MAX} characters or fewer.`}
                    </p>
                  ) : null}
                </div>
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Category
                    <RequiredMark />
                  </span>
                  <select
                    id="cat-select"
                    name="category"
                    required
                    value={category}
                    onChange={(e) => {
                      setCategory(e.target.value);
                      if (e.target.value !== OTHER_CATEGORY) setCategoryOther('');
                      if (e.target.value === 'IDs & Cards') setIsPrivacyBlurred(true);
                    }}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  >
                    {ITEM_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {category === OTHER_CATEGORY && (
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Please specify the item category
                    <RequiredMark />
                  </span>
                  <input
                    id="category-other-input"
                    name="categoryOther"
                    data-label="Item category"
                    type="text"
                    required
                    minLength={CATEGORY_OTHER_MIN}
                    maxLength={CATEGORY_OTHER_MAX}
                    value={categoryOther}
                    onChange={(e) => setCategoryOther(e.target.value)}
                    placeholder="e.g., Water Bottle, Umbrella, Calculator"
                    {...fieldProps('categoryOther')}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                  <FieldError id="categoryOther-error" message={errors.categoryOther} />
                </label>
              )}

              {/* Found + IDs & Cards: Name Printed on ID (Auto-masked) */}
              {showIdNameField && (
                <div className="rounded-lg border border-outline-variant bg-accent-container/30 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="id-printed-name" className="font-label text-label-md text-on-surface flex items-center gap-1.5">
                      <IdCard className="w-4 h-4 text-primary" aria-hidden="true" />
                      <span>Name Printed on ID (Auto-Masked Publicly)</span>
                      <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
                    </label>
                    <span className="px-2 py-0.5 rounded-full bg-surface border border-outline-variant font-mono text-label-sm text-primary">
                      Public preview: <strong>{maskPrintedIdName(idPrintedName, user?.college || 'CISTM')}</strong>
                    </span>
                  </div>
                  <input
                    id="id-printed-name"
                    type="text"
                    value={idPrintedName}
                    onChange={(e) => setIdPrintedName(e.target.value)}
                    placeholder="e.g., Maria Clara Santos"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                  <p className="font-body text-body-sm text-on-surface-muted">
                    Full names are never shown on the public feed—only initials and college acronym appear.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Location within PLM
                    <RequiredMark />
                  </span>
                  <select
                    id="loc-select"
                    name="building"
                    data-label="Campus location"
                    required
                    {...fieldProps('building')}
                    value={pinState.building}
                    onChange={(e) => handleBuildingSelect(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  >
                    <option value="" disabled>
                      Select a campus location
                    </option>
                    {PLM_BUILDINGS.map((b) => (
                      <option key={b.code} value={b.code}>
                        {b.selectLabel}
                      </option>
                    ))}
                  </select>
                  <FieldError id="building-error" message={errors.building} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span id="date-label" className="font-label text-label-md text-on-surface">
                    {isFound ? 'Date & Time Found' : 'Last Seen Date & Time'}
                    <RequiredMark />
                  </span>
                  <input
                    id="date-input"
                    name="eventAt"
                    data-label="Date and time"
                    required
                    {...fieldProps('eventAt')}
                    type="datetime-local"
                    value={eventAt}
                    max={toLocalDateTimeInput()}
                    onChange={(e) => setEventAt(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                  <FieldError id="eventAt-error" message={errors.eventAt} />
                </label>
              </div>

              {/* Map Pin Modal Trigger */}
              <div className="rounded-lg border border-outline-variant bg-surface-muted/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="w-10 h-10 rounded-full bg-brand text-on-brand flex items-center justify-center shrink-0">
                    <MapPin className="w-5 h-5 text-accent" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-title text-title-md text-on-surface">Exact Campus Pin</p>
                    <p id="pinned-label" className="font-mono text-mono-sm text-primary">
                      Pinned: {pinnedLabelText}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMapModalOpen(true)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-surface border border-outline-variant text-primary hover:bg-primary-container font-label text-label-lg transition-colors"
                >
                  <MapIcon className="w-4 h-4" aria-hidden="true" />
                  <span>{isOtherSpot ? 'Mark Spot on Map (optional)' : 'Pinpoint on Map'}</span>
                </button>
              </div>

              {isOtherSpot && (
                <label className="flex flex-col gap-1.5">
                  <span className="font-label text-label-md text-on-surface">
                    Landmark or what&apos;s nearby
                    <RequiredMark />
                  </span>
                  <input
                    id="other-spot-landmark"
                    name="landmark"
                    data-label="Landmark"
                    type="text"
                    required
                    {...fieldProps('landmark')}
                    minLength={LANDMARK_MIN}
                    maxLength={LANDMARK_MAX}
                    value={pinState.landmark}
                    onChange={(e) => setPinState((prev) => ({ ...prev, landmark: e.target.value }))}
                    placeholder="e.g., Parking area near the gazebo, Muralla gate"
                    className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                  <FieldError id="landmark-error" message={errors.landmark} />
                  <span className="font-body text-body-sm text-on-surface-muted">
                    Not a listed building? No problem: describe the spot. Marking it on the map is optional.
                  </span>
                </label>
              )}

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-label-md text-on-surface">
                  Description &amp; Public Details
                  <RequiredMark />
                </span>
                <textarea
                  rows={3}
                  name="description"
                  data-label="Description"
                  required
                  minLength={4}
                  maxLength={2000}
                  {...fieldProps('description')}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe color, brand, room number, or general appearance..."
                  className="w-full p-3.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
                <FieldError id="description-error" message={errors.description} />
              </label>

              {/* Lost-Only: Distinguishing Details */}
              {!isFound && (
                <div className="space-y-2">
                  <label className="flex flex-col gap-1.5">
                    <span className="font-label text-label-md text-on-surface">
                      Distinguishing Details (For Finder Verification){' '}
                      <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
                    </span>
                    <input
                      type="text"
                      value={distinguishingDetails}
                      onChange={(e) => setDistinguishingDetails(e.target.value)}
                      placeholder="e.g., Small dent near the base, PLM CS sticker on the back, or initials under the cap"
                      className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                    />
                    <span className="font-body text-body-sm text-on-surface-muted">
                      Helps finders confirm they matched the exact item before messaging you.
                    </span>
                  </label>
                </div>
              )}

              {/* Found-Only: Custody Toggle & Hidden Verification Question */}
              {isFound && (
                <div className="space-y-6">
                  <div className="space-y-3">
                    <span className="font-label text-label-md text-on-surface block">
                      Item Custody
                      <RequiredMark />
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="cursor-pointer">
                        <input
                          type="radio"
                          name="custody"
                          value="with_finder"
                          checked={custody === 'with_finder'}
                          onChange={() => setCustody('with_finder')}
                          className="peer sr-only"
                        />
                        <div className="p-3.5 rounded-lg border border-outline-variant peer-checked:border-primary peer-checked:bg-primary-container/50 flex items-center gap-3">
                          <UserCheck className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                          <div>
                            <p className="font-label text-label-lg text-on-surface">With Finder</p>
                            <p className="font-body text-body-sm text-on-surface-muted">
                              I will hand it over after chat verification
                            </p>
                          </div>
                        </div>
                      </label>
                      <label className="cursor-pointer">
                        <input
                          type="radio"
                          name="custody"
                          value="surrendered"
                          checked={custody === 'surrendered'}
                          onChange={() => setCustody('surrendered')}
                          className="peer sr-only"
                        />
                        <div className="p-3.5 rounded-lg border border-outline-variant peer-checked:border-primary peer-checked:bg-primary-container/50 flex items-center gap-3">
                          <Building2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                          <div>
                            <p className="font-label text-label-lg text-on-surface">
                              Surrendered to Lost &amp; Found Desk
                            </p>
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
                            {DESK_LOCATIONS.map((desk) => (
                              <option key={desk} value={desk}>
                                {desk}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>

                  {custody === 'with_finder' && (
                    <div className="rounded-lg border border-outline-variant bg-surface-muted/50 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="sec-question" className="font-label text-label-md text-on-surface flex items-center gap-1.5">
                          <ShieldAlert className="w-4 h-4 text-primary" aria-hidden="true" />
                          <span>
                            Hidden Verification Question (Anti-Scam)
                            <RequiredMark />
                          </span>
                        </label>
                        <span className="px-2 py-0.5 rounded-full bg-accent-container text-on-accent-container font-label text-label-sm">
                          Required for With Finder
                        </span>
                      </div>
                      <input
                        id="sec-question"
                        name="securityQuestion"
                        data-label="Verification question"
                        type="text"
                        required
                        minLength={5}
                        maxLength={240}
                        {...fieldProps('securityQuestion')}
                        value={securityQuestion}
                        onChange={(e) => setSecurityQuestion(e.target.value)}
                        placeholder="e.g., What sticker is on the bottom of the tumbler?"
                        className="w-full px-3.5 py-2.5 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                      />
                      <FieldError id="securityQuestion-error" message={errors.securityQuestion} />
                      <p className="font-body text-body-sm text-on-surface-muted">
                        Claimants must answer this in 1 attempt before unlocking direct messaging with you.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Image Upload Area with Privacy Blur Tool */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-label text-label-md text-on-surface">
                    Item Photo &amp; Privacy Blur Tool{' '}
                    <span className="font-body text-body-sm text-on-surface-muted">(optional)</span>
                  </span>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      id="privacy-blur-toggle"
                      type="checkbox"
                      checked={isPrivacyBlurred}
                      onChange={(e) => setIsPrivacyBlurred(e.target.checked)}
                      className="rounded border-outline text-primary focus:ring-primary"
                    />
                    <span className="font-label text-label-sm text-primary flex items-center gap-1">
                      <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                      Mask PLM IDs, ATM cards &amp; sensitive numbers
                    </span>
                  </label>
                </div>

                <label className="border-2 border-dashed border-outline rounded-lg p-6 flex flex-col items-center justify-center gap-2 text-center bg-surface-muted/50 hover:bg-surface-muted cursor-pointer transition-colors">
                  <input type="file" accept="image/*" onChange={handleFileChange} className="sr-only" />
                  {photoUrl ? (
                    <div className="space-y-2">
                      <img
                        src={photoUrl}
                        alt="Uploaded item preview"
                        className={`max-h-48 rounded-lg object-contain mx-auto border border-outline-variant ${
                          isPrivacyBlurred ? 'blur-md' : ''
                        }`}
                      />
                      <p className="font-label text-label-sm text-primary">
                        {uploadingPhoto ? 'Uploading...' : 'Photo uploaded · Click to replace'}
                      </p>
                    </div>
                  ) : (
                    <>
                      <span className="w-11 h-11 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center">
                        <UploadCloud className="w-5 h-5" aria-hidden="true" />
                      </span>
                      <p className="font-title text-title-md text-on-surface">
                        {uploadingPhoto ? 'Uploading item photo...' : 'Click to upload an item photo'}
                      </p>
                      <p className="font-body text-body-sm text-on-surface-muted">
                        PNG, JPG or WebP up to 20MB (auto-compressed) · Permanently purged 7 days after Returned
                      </p>
                    </>
                  )}
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => navigate('/browse')}
                  className="px-5 py-2.5 rounded border border-outline-variant font-label text-label-lg text-on-surface hover:bg-surface-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || uploadingPhoto}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg disabled:opacity-60"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>{submitting ? 'Publishing...' : editId ? 'Save Item Changes' : 'Publish Item Report'}</span>
                </button>
              </div>
            </form>
          )}
        </main>
      </div>

      <MapPinModal
        open={mapModalOpen}
        initial={pinState}
        onClose={() => setMapModalOpen(false)}
        onConfirm={(next) => {
          setPinState(next);
          setMapModalOpen(false);
        }}
      />

      {submittedTicket && (
        <div
          className="fixed inset-0 z-50 bg-scrim/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface rounded-xl border border-outline-variant max-w-md w-full p-6 text-center space-y-4">
            <span className="w-12 h-12 rounded-full bg-found-container text-on-found-container inline-flex items-center justify-center">
              <Check className="w-6 h-6" aria-hidden="true" />
            </span>
            <h3 className="font-headline text-headline-sm text-on-surface">
              {editId ? 'Report updated!' : 'Report submitted!'}
            </h3>
            <p className="font-body text-body-md text-on-surface-muted">
              Your report (<span className="font-mono text-primary">{submittedTicket}</span>) is now live on PLMahanap.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => navigate(`/items/${submittedTicket}`)}
                className="flex-1 py-2.5 rounded border border-outline-variant font-label text-label-lg text-on-surface hover:bg-surface-muted"
              >
                View Listing
              </button>
              <button
                type="button"
                onClick={() => navigate('/my-reports')}
                className="flex-1 py-2.5 rounded bg-primary text-on-primary font-label text-label-lg hover:bg-primary-hover"
              >
                View My Reports
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
