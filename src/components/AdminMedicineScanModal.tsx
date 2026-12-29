import { type ChangeEvent, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ALLOWED_SCAN_MIME_TYPES,
  BARCODE_CHECK_DIGIT_ERROR_MESSAGE,
  FIELD_LABELS,
  MAX_SCAN_PHOTO_BYTES,
  MAX_SCAN_PHOTOS,
  SCANNED_FIELD_KEYS,
  deduplicateExtraPhotoRequests,
  evaluatePhotoQualityWarning,
  formatIsoToDdMmYyyy,
  getMissingCloseUpFields,
  getUnconfirmedLowConfidenceFields,
  mergeRescanValues,
  normalizeBarcodeGtinForDb,
  parseMrpValue,
  validateBarcodeCheckDigit,
  validateDateOrder,
  validateRequiredFrontBackPhotos,
  validateStrengthFormat,
  type ConfidenceLevel,
  type ConflictValueEntry,
  type MedicineScanExtraction,
  type PhotoQualityMetrics,
  type RequestedExtraPhoto,
  type ScanDuplicateMatch,
  type ScannedFieldKey,
  type ValidationStatus,
} from '../../shared/medicineScanHelpers';
import { ApiError, apiRequest } from '../lib/api';

interface AdminMedicineScanModalProps {
  open: boolean;
  pharmacyId: string;
  accessToken?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}

interface LocalScanPhoto {
  id: string;
  file: File;
  previewUrl: string;
  label: string;
  qualityMetrics: PhotoQualityMetrics | null;
  qualityWarning: string | null;
}

interface ScanApiResponse {
  model: string;
  elapsedMs?: number;
  attempts?: number;
  retriedOnTimeout?: boolean;
  scanId?: string;
  scanSessionToken?: string;
  extraction: MedicineScanExtraction;
  duplicates: ScanDuplicateMatch[];
  duplicateCheckError: string | null;
  photosProcessed: number;
  metadataSegmentsRemoved: number;
  todayIst: string;
}

interface SaveApiResponse {
  mode: 'new_medicine_and_batch' | 'add_batch';
  medicineName?: string;
  medicine?: { medicine_name: string; show_publicly: boolean };
  batch: { batch_number: string; quantity: number };
  dateWarnings: string[];
  strengthWarning?: string | null;
}

const DEFAULT_LABELS = ['Front', 'Back', 'Side', 'Blister', 'Close-up'];
const LABEL_OPTIONS = ['Front', 'Back', 'Side', 'Blister', 'Label', 'Close-up'];

const ALLOWED_SET = new Set<string>(ALLOWED_SCAN_MIME_TYPES);

function createEmptyValues(): Record<ScannedFieldKey, string> {
  return {
    medicine_name: '',
    brand_name: '',
    generic_name: '',
    salt_composition: '',
    manufacturer_name: '',
    strength: '',
    dosage_form: '',
    pack_size: '',
    mrp: '',
    batch_number: '',
    manufacturing_date: '',
    expiry_date: '',
    barcode: '',
  };
}

const MAX_SEND_DIMENSION = 1600;
const SKIP_RESIZE_BYTES = 600 * 1024;
const JPEG_SEND_QUALITY = 0.86;
// Keep combined base64 JSON payload safely under Vercel's 4.5 MB serverless limit.
const MAX_TOTAL_SCAN_PAYLOAD_BYTES = Math.floor(3.8 * 1024 * 1024);
const ADD_BATCH_VISIBLE_KEYS: ScannedFieldKey[] = [
  'batch_number',
  'mrp',
  'manufacturing_date',
  'expiry_date',
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = src;
  });
}

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.floor((b64.length * 3) / 4);
}

/**
 * Resizes large phone photos down to at most 1600px on the longest edge (JPEG q=0.86)
 * so tiny embossed strip print remains crisp while upload + AI scan stay fast.
 * Keeps original image untouched in previewUrl.
 */
async function preparePhotoPayload(
  file: File,
  options?: { maxDimension?: number; quality?: number; forceCompress?: boolean }
): Promise<{
  dataBase64: string;
  originalBytes: number;
  sentBytes: number;
  resized: boolean;
}> {
  const originalBytes = file.size;
  const maxDimension = options?.maxDimension ?? MAX_SEND_DIMENSION;
  const quality = options?.quality ?? JPEG_SEND_QUALITY;
  const forceCompress = options?.forceCompress === true;
  if (typeof document === 'undefined' || (!forceCompress && originalBytes <= SKIP_RESIZE_BYTES)) {
    const dataBase64 = await fileToBase64(file);
    return { dataBase64, originalBytes, sentBytes: originalBytes, resized: false };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) {
      const dataBase64 = await fileToBase64(file);
      return { dataBase64, originalBytes, sentBytes: originalBytes, resized: false };
    }

    const longest = Math.max(w, h);
    const scale = longest > maxDimension ? maxDimension / longest : 1;
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const dataBase64 = await fileToBase64(file);
      return { dataBase64, originalBytes, sentBytes: originalBytes, resized: false };
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Paint white background in case PNG/WebP has transparency
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const jpegDataUrl = canvas.toDataURL('image/jpeg', quality);
    const sentBytes = estimateDataUrlBytes(jpegDataUrl);

    if (forceCompress || sentBytes < originalBytes) {
      return { dataBase64: jpegDataUrl, originalBytes, sentBytes, resized: scale < 1 || file.type !== 'image/jpeg' };
    }
    const dataBase64 = await fileToBase64(file);
    return { dataBase64, originalBytes, sentBytes: originalBytes, resized: false };
  } catch {
    const dataBase64 = await fileToBase64(file);
    return { dataBase64, originalBytes, sentBytes: originalBytes, resized: false };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Lightweight, non-blocking client-side image quality measurement using
 * natural dimensions plus downscaled greyscale Laplacian variance (sharpness)
 * and luminance standard deviation (contrast / glare).
 */
async function assessPhotoQuality(file: File): Promise<PhotoQualityMetrics | null> {
  if (typeof document === 'undefined') return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) return null;

    const sampleMax = 360;
    const scale = Math.min(1, sampleMax / Math.max(w, h));
    const sw = Math.max(8, Math.round(w * scale));
    const sh = Math.max(8, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { width: w, height: h, blurVariance: 999, contrastStdDev: 50 };
    ctx.drawImage(img, 0, 0, sw, sh);
    const pixels = ctx.getImageData(0, 0, sw, sh).data;

    const total = sw * sh;
    const gray = new Float32Array(total);
    let lumSum = 0;
    let lumSumSq = 0;
    for (let i = 0; i < total; i += 1) {
      const o = i * 4;
      const g = 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
      gray[i] = g;
      lumSum += g;
      lumSumSq += g * g;
    }
    const lumMean = total > 0 ? lumSum / total : 0;
    const contrastVariance = total > 0 ? Math.max(0, lumSumSq / total - lumMean * lumMean) : 0;
    const contrastStdDev = Math.sqrt(contrastVariance);

    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let y = 1; y < sh - 1; y += 1) {
      for (let x = 1; x < sw - 1; x += 1) {
        const idx = y * sw + x;
        const lap =
          gray[idx - sw] + gray[idx + sw] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        count += 1;
      }
    }
    const blurVariance =
      count > 0 ? Math.max(0, sumSq / count - (sum / count) * (sum / count)) : 999;

    return { width: w, height: h, blurVariance, contrastStdDev };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function AdminMedicineScanModal({
  open,
  pharmacyId,
  accessToken,
  onClose,
  onSaved,
}: AdminMedicineScanModalProps) {
  const [step, setStep] = useState<'photos' | 'review'>('photos');
  const [photos, setPhotos] = useState<LocalScanPhoto[]>([]);
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);

  // Scan state
  const [scanning, setScanning] = useState(false);
  const [scanStage, setScanStage] = useState<'resizing' | 'reading' | null>(null);
  const [scanElapsedSec, setScanElapsedSec] = useState(0);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanMeta, setScanMeta] = useState<{
    model: string;
    elapsedMs?: number;
    attempts?: number;
    retriedOnTimeout?: boolean;
    originalBytes?: number;
    sentBytes?: number;
    photosProcessed: number;
    metadataSegmentsRemoved: number;
    hasVisibleText: boolean;
    todayIst?: string;
    source: 'scan' | 'manual_after_scan';
  } | null>(null);

  // Editable form state
  const [values, setValues] = useState<Record<ScannedFieldKey, string>>(createEmptyValues);
  const [rawPrintedMap, setRawPrintedMap] = useState<Partial<Record<ScannedFieldKey, string>>>({});
  const [fieldNotes, setFieldNotes] = useState<Partial<Record<ScannedFieldKey, string>>>({});
  const [confidenceMap, setConfidenceMap] = useState<Partial<Record<ScannedFieldKey, ConfidenceLevel>>>({});
  const [sourceImageMap, setSourceImageMap] = useState<Partial<Record<ScannedFieldKey, string>>>({});
  const [validationMap, setValidationMap] = useState<
    Partial<Record<ScannedFieldKey, { status: ValidationStatus; message: string | null }>>
  >({});
  const [conflictKeys, setConflictKeys] = useState<ScannedFieldKey[]>([]);
  const [conflictValuesMap, setConflictValuesMap] = useState<
    Partial<Record<ScannedFieldKey, ConflictValueEntry[]>>
  >({});
  const [confirmedConflictKeys, setConfirmedConflictKeys] = useState<ScannedFieldKey[]>([]);
  const [requestedExtraPhotos, setRequestedExtraPhotos] = useState<RequestedExtraPhoto[]>([]);
  const [lowConfidenceKeys, setLowConfidenceKeys] = useState<ScannedFieldKey[]>([]);
  const [confirmedKeys, setConfirmedKeys] = useState<ScannedFieldKey[]>([]);
  const [derivedDateKeys, setDerivedDateKeys] = useState<ScannedFieldKey[]>([]);
  const [confirmedDerivedDateKeys, setConfirmedDerivedDateKeys] = useState<ScannedFieldKey[]>([]);
  const [barcodeMismatchConfirmed, setBarcodeMismatchConfirmed] = useState(false);
  const [manuallyEditedKeys, setManuallyEditedKeys] = useState<ScannedFieldKey[]>([]);
  const [pendingRescanDiffs, setPendingRescanDiffs] = useState<
    Partial<Record<ScannedFieldKey, { current: string; scanned: string }>>
  >({});
  const [scanSessionToken, setScanSessionToken] = useState<string | null>(null);
  const [finalConfirmed, setFinalConfirmed] = useState(false);
  const [createNewReason, setCreateNewReason] = useState('');

  // Manual stock quantity (NEVER estimated or defaulted)
  const [quantity, setQuantity] = useState('');
  const [includeInNextPublish, setIncludeInNextPublish] = useState(false);

  // Duplicate detection & save mode
  const [duplicates, setDuplicates] = useState<ScanDuplicateMatch[]>([]);
  const [duplicateCheckLoading, setDuplicateCheckLoading] = useState(false);
  const [duplicateCheckError, setDuplicateCheckError] = useState<string | null>(null);
  const [saveMode, setSaveMode] = useState<'new_medicine_and_batch' | 'add_batch'>('new_medicine_and_batch');
  const [selectedMedicineId, setSelectedMedicineId] = useState<string | null>(null);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const photosRef = useRef<LocalScanPhoto[]>([]);
  photosRef.current = photos;

  const revokeAllPhotos = useCallback(() => {
    for (const p of photosRef.current) {
      URL.revokeObjectURL(p.previewUrl);
    }
  }, []);

  // Reset modal completely when closed or opened
  useEffect(() => {
    if (!open) {
      revokeAllPhotos();
      setPhotos([]);
      setActivePhotoId(null);
      setStep('photos');
      setPhotoError(null);
      setScanning(false);
      setScanStage(null);
      setScanElapsedSec(0);
      setScanError(null);
      setScanMeta(null);
      setValues(createEmptyValues());
      setRawPrintedMap({});
      setFieldNotes({});
      setConfidenceMap({});
      setSourceImageMap({});
      setValidationMap({});
      setConflictKeys([]);
      setConflictValuesMap({});
      setConfirmedConflictKeys([]);
      setRequestedExtraPhotos([]);
      setLowConfidenceKeys([]);
      setConfirmedKeys([]);
      setDerivedDateKeys([]);
      setConfirmedDerivedDateKeys([]);
      setBarcodeMismatchConfirmed(false);
      setManuallyEditedKeys([]);
      setPendingRescanDiffs({});
      setScanSessionToken(null);
      setFinalConfirmed(false);
      setCreateNewReason('');
      setQuantity('');
      setIncludeInNextPublish(false);
      setDuplicates([]);
      setDuplicateCheckError(null);
      setSaveMode('new_medicine_and_batch');
      setSelectedMedicineId(null);
      setSaveError(null);
      setSaving(false);
    }
  }, [open, revokeAllPhotos]);

  // Live elapsed-second counter while scanning
  useEffect(() => {
    if (!scanning) {
      setScanElapsedSec(0);
      return;
    }
    const started = Date.now();
    const id = setInterval(() => {
      setScanElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [scanning]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      revokeAllPhotos();
    };
  }, [revokeAllPhotos]);

  // Debounced duplicate check while editing review fields
  useEffect(() => {
    if (!open || step !== 'review') return;
    const hasSeed =
      values.medicine_name.trim().length >= 2 ||
      values.brand_name.trim().length >= 2 ||
      values.generic_name.trim().length >= 2 ||
      values.barcode.trim().length >= 8;
    if (!hasSeed) {
      setDuplicates([]);
      setDuplicateCheckError(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setDuplicateCheckLoading(true);
      setDuplicateCheckError(null);
      try {
        const res = await apiRequest<{ duplicates: ScanDuplicateMatch[] }>(
          `/api/admin/pharmacies/${pharmacyId}/medicines/scan/check-duplicates`,
          {
            method: 'POST',
            accessToken,
            body: {
              medicine_name: values.medicine_name,
              brand_name: values.brand_name,
              generic_name: values.generic_name,
              manufacturer_name: values.manufacturer_name,
              strength: values.strength,
              dosage_form: values.dosage_form,
              pack_size: values.pack_size,
              barcode: values.barcode,
              batch_number: values.batch_number,
            },
          }
        );
        if (!cancelled) {
          setDuplicates(res.duplicates);
        }
      } catch (err) {
        if (!cancelled) {
          setDuplicateCheckError(
            err instanceof ApiError ? err.message : 'Could not check existing medicines.'
          );
        }
      } finally {
        if (!cancelled) setDuplicateCheckLoading(false);
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    step,
    pharmacyId,
    accessToken,
    values.medicine_name,
    values.brand_name,
    values.generic_name,
    values.manufacturer_name,
    values.strength,
    values.dosage_form,
    values.pack_size,
    values.barcode,
    values.batch_number,
  ]);

  const activePhoto = useMemo(
    () => photos.find((p) => p.id === activePhotoId) ?? photos[0] ?? null,
    [photos, activePhotoId]
  );

  const selectedMatch = useMemo(
    () => duplicates.find((d) => d.medicineId === selectedMedicineId) ?? null,
    [duplicates, selectedMedicineId]
  );

  const hasFrontAndBack = useMemo(
    () => validateRequiredFrontBackPhotos(photos),
    [photos]
  );

  const strongDuplicates = useMemo(
    () => duplicates.filter((d) => d.isStrongDuplicate),
    [duplicates]
  );

  const requiresDuplicateReason =
    saveMode === 'new_medicine_and_batch' && strongDuplicates.length > 0;

  const visibleLowConfidenceKeys = useMemo(() => {
    if (saveMode === 'add_batch') {
      return lowConfidenceKeys.filter((k) => ADD_BATCH_VISIBLE_KEYS.includes(k));
    }
    return lowConfidenceKeys;
  }, [lowConfidenceKeys, saveMode]);

  const visibleConflictKeys = useMemo(() => {
    if (saveMode === 'add_batch') {
      return conflictKeys.filter((k) => ADD_BATCH_VISIBLE_KEYS.includes(k));
    }
    return conflictKeys;
  }, [conflictKeys, saveMode]);

  const visibleDerivedDateKeys = useMemo(() => {
    if (saveMode === 'add_batch') {
      return derivedDateKeys.filter((k) => ADD_BATCH_VISIBLE_KEYS.includes(k));
    }
    return derivedDateKeys;
  }, [derivedDateKeys, saveMode]);

  const unconfirmedLowFields = useMemo(
    () => getUnconfirmedLowConfidenceFields(visibleLowConfidenceKeys, confirmedKeys),
    [visibleLowConfidenceKeys, confirmedKeys]
  );

  const unconfirmedConflicts = useMemo(
    () => getUnconfirmedLowConfidenceFields(visibleConflictKeys, confirmedConflictKeys),
    [visibleConflictKeys, confirmedConflictKeys]
  );

  const unconfirmedDerivedDateFields = useMemo(
    () =>
      visibleDerivedDateKeys.filter(
        (k) => !confirmedDerivedDateKeys.includes(k) && !confirmedKeys.includes(k)
      ),
    [visibleDerivedDateKeys, confirmedDerivedDateKeys, confirmedKeys]
  );

  // Separate summary count so a field is never double-counted across banners.
  const unconfirmedLowOnlyFields = useMemo(
    () =>
      unconfirmedLowFields.filter(
        (k) => !visibleConflictKeys.includes(k) && !visibleDerivedDateKeys.includes(k)
      ),
    [unconfirmedLowFields, visibleConflictKeys, visibleDerivedDateKeys]
  );

  const missingCloseUpFields = useMemo(
    () => getMissingCloseUpFields(values),
    [values]
  );

  const deduplicatedExtraPhotos = useMemo(
    () => deduplicateExtraPhotoRequests(requestedExtraPhotos, missingCloseUpFields),
    [requestedExtraPhotos, missingCloseUpFields]
  );

  const liveDateCheck = useMemo(
    () => validateDateOrder(values.manufacturing_date, values.expiry_date, scanMeta?.todayIst),
    [values.manufacturing_date, values.expiry_date, scanMeta?.todayIst]
  );

  const liveMrpCheck = useMemo(
    () => (values.mrp.trim() ? parseMrpValue(values.mrp) : { ok: true, error: null }),
    [values.mrp]
  );

  const liveStrengthCheck = useMemo(
    () => (saveMode === 'new_medicine_and_batch' && values.strength.trim() ? validateStrengthFormat(values.strength) : null),
    [saveMode, values.strength]
  );

  const liveBarcodeCheck = useMemo(
    () =>
      saveMode === 'new_medicine_and_batch' && values.barcode.trim()
        ? validateBarcodeCheckDigit(values.barcode)
        : null,
    [saveMode, values.barcode]
  );

  const barcodeMismatchNeedsAck = useMemo(() => {
    if (!liveBarcodeCheck || liveBarcodeCheck.valid) return false;
    // If barcode is already covered by an unconfirmed low-confidence/conflict checkbox, don't duplicate
    if (visibleLowConfidenceKeys.includes('barcode') && !confirmedKeys.includes('barcode')) {
      return false;
    }
    if (visibleConflictKeys.includes('barcode') && !confirmedConflictKeys.includes('barcode')) {
      return false;
    }
    return !barcodeMismatchConfirmed && !confirmedKeys.includes('barcode');
  }, [
    liveBarcodeCheck,
    visibleLowConfidenceKeys,
    visibleConflictKeys,
    confirmedKeys,
    confirmedConflictKeys,
    barcodeMismatchConfirmed,
  ]);

  const hasPendingRescanDiffs = Object.keys(pendingRescanDiffs).length > 0;

  if (!open) return null;

  function addFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setPhotoError(null);

    const remaining = MAX_SCAN_PHOTOS - photos.length;
    if (remaining <= 0) {
      setPhotoError(`You can add up to ${MAX_SCAN_PHOTOS} photos per scan.`);
      return;
    }

    const added: LocalScanPhoto[] = [];
    const errors: string[] = [];

    for (const file of Array.from(fileList)) {
      if (added.length >= remaining) {
        errors.push(`Only ${MAX_SCAN_PHOTOS} photos are allowed per scan.`);
        break;
      }
      if (!ALLOWED_SET.has(file.type)) {
        errors.push(`"${file.name}" is not a JPEG, PNG, or WebP image.`);
        continue;
      }
      if (file.size === 0 || file.size > MAX_SCAN_PHOTO_BYTES) {
        errors.push(`"${file.name}" must be under 5 MB.`);
        continue;
      }
      const usedLabels = new Set(photos.concat(added).map((p) => p.label.toLowerCase()));
      let defaultLabel = '';
      if (!usedLabels.has('front')) defaultLabel = 'Front';
      else if (!usedLabels.has('back')) defaultLabel = 'Back';
      else {
        const nextIndex = photos.length + added.length;
        defaultLabel = DEFAULT_LABELS[nextIndex] ?? `Photo ${nextIndex + 1}`;
      }

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      added.push({
        id,
        file,
        previewUrl: URL.createObjectURL(file),
        label: defaultLabel,
        qualityMetrics: null,
        qualityWarning: null,
      });

      // Run non-blocking, label-aware image quality check asynchronously
      void assessPhotoQuality(file).then((metrics) => {
        if (!metrics) return;
        setPhotos((prev) =>
          prev.map((p) =>
            p.id === id
              ? {
                  ...p,
                  qualityMetrics: metrics,
                  qualityWarning: evaluatePhotoQualityWarning(metrics, p.label),
                }
              : p
          )
        );
      });
    }

    if (errors.length > 0) setPhotoError(errors[0]);
    if (added.length > 0) {
      setPhotos((prev) => [...prev, ...added]);
      setActivePhotoId((prev) => prev ?? added[0].id);
    }
  }

  function handleFileInput(e: ChangeEvent<HTMLInputElement>) {
    addFiles(e.target.files);
    e.target.value = '';
  }

  function removePhoto(id: string) {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      const next = prev.filter((p) => p.id !== id);
      if (activePhotoId === id) {
        setActivePhotoId(next[0]?.id ?? null);
      }
      return next;
    });
  }

  function updatePhotoLabel(id: string, label: string) {
    const clean = label.slice(0, 40);
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              label: clean,
              qualityWarning: p.qualityMetrics
                ? evaluatePhotoQualityWarning(p.qualityMetrics, clean)
                : null,
            }
          : p
      )
    );
  }

  async function runAiScan() {
    const labelCheck = validateRequiredFrontBackPhotos(photos);
    if (!labelCheck.ok) {
      setPhotoError(labelCheck.error);
      if (step === 'review') setScanError(labelCheck.error);
      return;
    }

    setScanning(true);
    setScanStage('resizing');
    setScanError(null);
    setSaveError(null);
    setPhotoError(null);

    try {
      const compressionTiers: Array<{ maxDimension: number; quality: number; forceCompress: boolean }> = [
        { maxDimension: MAX_SEND_DIMENSION, quality: JPEG_SEND_QUALITY, forceCompress: false },
        { maxDimension: 1280, quality: 0.78, forceCompress: true },
        { maxDimension: 1024, quality: 0.7, forceCompress: true },
      ];

      let prepared = await Promise.all(
        photos.map(async (p) => {
          const payload = await preparePhotoPayload(p.file, compressionTiers[0]);
          return {
            label: p.label.trim() || 'Pack photo',
            dataBase64: payload.dataBase64,
            originalBytes: payload.originalBytes,
            sentBytes: payload.sentBytes,
          };
        })
      );

      let serializedPayloadLen = JSON.stringify({
        photos: prepared.map((p) => ({ label: p.label, dataBase64: p.dataBase64 })),
      }).length;

      for (let tierIdx = 1; tierIdx < compressionTiers.length && serializedPayloadLen > MAX_TOTAL_SCAN_PAYLOAD_BYTES; tierIdx += 1) {
        const tier = compressionTiers[tierIdx];
        prepared = await Promise.all(
          photos.map(async (p) => {
            const payload = await preparePhotoPayload(p.file, tier);
            return {
              label: p.label.trim() || 'Pack photo',
              dataBase64: payload.dataBase64,
              originalBytes: payload.originalBytes,
              sentBytes: payload.sentBytes,
            };
          })
        );
        serializedPayloadLen = JSON.stringify({
          photos: prepared.map((p) => ({ label: p.label, dataBase64: p.dataBase64 })),
        }).length;
      }

      if (serializedPayloadLen > Math.floor(4.2 * 1024 * 1024)) {
        setScanError(
          'These photos together exceed the 4 MB upload limit. Remove one extra photo or upload smaller images and try again.'
        );
        setScanning(false);
        setScanStage(null);
        return;
      }

      const originalBytes = prepared.reduce((sum, p) => sum + p.originalBytes, 0);
      const sentBytes = prepared.reduce((sum, p) => sum + p.sentBytes, 0);
      setScanStage('reading');

      const res = await apiRequest<ScanApiResponse>(
        `/api/admin/pharmacies/${pharmacyId}/medicines/scan`,
        {
          method: 'POST',
          accessToken,
          body: {
            photos: prepared.map((p) => ({ label: p.label, dataBase64: p.dataBase64 })),
          },
        }
      );

      const nextRaw: Partial<Record<ScannedFieldKey, string>> = {};
      const nextNotes: Partial<Record<ScannedFieldKey, string>> = {};
      const nextConfidence: Partial<Record<ScannedFieldKey, ConfidenceLevel>> = {};
      const nextSource: Partial<Record<ScannedFieldKey, string>> = {};
      const nextValidation: Partial<
        Record<ScannedFieldKey, { status: ValidationStatus; message: string | null }>
      > = {};
      const nextConflicts: ScannedFieldKey[] = [];
      const nextConflictValues: Partial<Record<ScannedFieldKey, ConflictValueEntry[]>> = {};
      const nextLow: ScannedFieldKey[] = [];
      const nextDerived: ScannedFieldKey[] = [];

      for (const key of SCANNED_FIELD_KEYS) {
        const f = res.extraction.fields[key];
        if (f.exactPrintedText || f.rawPrinted) nextRaw[key] = f.exactPrintedText || f.rawPrinted;
        if (f.note) nextNotes[key] = f.note;
        nextConfidence[key] = f.confidence;
        if (f.sourceImage) nextSource[key] = f.sourceImage;
        if (f.validationStatus && f.validationStatus !== 'unchecked') {
          nextValidation[key] = { status: f.validationStatus, message: f.validationMessage };
        }
        if (f.conflictDetected) {
          nextConflicts.push(key);
          nextConflictValues[key] = f.conflictValues;
        }
        if (f.derivedFromMonthYear) nextDerived.push(key);
        if (f.confidence === 'low') nextLow.push(key);
      }

      const isRescan = step === 'review';
      if (isRescan && manuallyEditedKeys.length > 0) {
        const merged = mergeRescanValues({
          currentValues: values,
          manuallyEditedKeys,
          newExtraction: res.extraction,
        });
        setValues(merged.mergedValues);
        setPendingRescanDiffs(merged.pendingDiffs);
      } else {
        const nextValues = createEmptyValues();
        for (const key of SCANNED_FIELD_KEYS) {
          nextValues[key] = res.extraction.fields[key].value;
        }
        setValues(nextValues);
        setPendingRescanDiffs({});
      }

      setRawPrintedMap(nextRaw);
      setFieldNotes(nextNotes);
      setConfidenceMap(nextConfidence);
      setSourceImageMap(nextSource);
      setValidationMap(nextValidation);
      setConflictKeys(nextConflicts);
      setConflictValuesMap(nextConflictValues);
      setConfirmedConflictKeys([]);
      setRequestedExtraPhotos(res.extraction.requestedExtraPhotos ?? []);
      setLowConfidenceKeys(nextLow);
      setConfirmedKeys([]);
      setDerivedDateKeys(nextDerived);
      setConfirmedDerivedDateKeys([]);
      setBarcodeMismatchConfirmed(false);
      setFinalConfirmed(false);
      setScanSessionToken(res.scanSessionToken ?? null);
      setDuplicates(res.duplicates);
      setDuplicateCheckError(res.duplicateCheckError);
      setScanMeta({
        model: res.model,
        elapsedMs: res.elapsedMs,
        attempts: res.attempts,
        retriedOnTimeout: res.retriedOnTimeout,
        originalBytes,
        sentBytes,
        photosProcessed: res.photosProcessed,
        metadataSegmentsRemoved: res.metadataSegmentsRemoved,
        hasVisibleText: res.extraction.hasVisibleText,
        todayIst: res.todayIst,
        source: 'scan',
      });

      if (res.duplicates.length === 0) {
        setSaveMode('new_medicine_and_batch');
        setSelectedMedicineId(null);
      }
      setStep('review');
    } catch (err) {
      // Keep ALL photos and typed values intact so user is never blocked on 429, offline, or timeout
      setScanError(
        err instanceof ApiError
          ? err.message
          : 'Could not read the photos right now. Your photos and entries are kept — please try again or enter the details manually.'
      );
      setScanMeta((prev) =>
        prev ?? {
          model: 'gemini-3.5-flash-lite',
          photosProcessed: photos.length,
          metadataSegmentsRemoved: 0,
          hasVisibleText: false,
          source: 'manual_after_scan',
        }
      );
      setStep('review');
    } finally {
      setScanning(false);
      setScanStage(null);
    }
  }

  function skipToManual() {
    setScanError(null);
    setScanSessionToken(null);
    setScanMeta({
      model: 'gemini-3.5-flash-lite',
      photosProcessed: photos.length,
      metadataSegmentsRemoved: 0,
      hasVisibleText: false,
      source: 'manual_after_scan',
    });
    setStep('review');
  }

  function toggleConfirmField(key: ScannedFieldKey) {
    const willConfirm = !confirmedKeys.includes(key);
    setConfirmedKeys((prev) =>
      willConfirm ? [...prev, key] : prev.filter((k) => k !== key)
    );
    // Keep derived-date confirmation in sync when a derived date is also low-confidence
    if (derivedDateKeys.includes(key)) {
      setConfirmedDerivedDateKeys((prev) =>
        willConfirm
          ? prev.includes(key)
            ? prev
            : [...prev, key]
          : prev.filter((k) => k !== key)
      );
    }
    if (key === 'barcode') {
      setBarcodeMismatchConfirmed(willConfirm);
    }
    setFinalConfirmed(false);
  }

  function toggleConfirmDerivedDate(key: ScannedFieldKey) {
    setConfirmedDerivedDateKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
    setFinalConfirmed(false);
  }

  function toggleConfirmConflict(key: ScannedFieldKey) {
    setConfirmedConflictKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
    setFinalConfirmed(false);
  }

  function applyConflictChoice(key: ScannedFieldKey, chosenValue: string) {
    updateFieldValue(key, chosenValue);
    setConfirmedConflictKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    setConfirmedKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    if (derivedDateKeys.includes(key)) {
      setConfirmedDerivedDateKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    }
  }

  function applyPendingDiff(key: ScannedFieldKey, useScanned: boolean) {
    const diff = pendingRescanDiffs[key];
    if (!diff) return;
    if (useScanned) {
      setValues((prev) => ({ ...prev, [key]: diff.scanned }));
      setManuallyEditedKeys((prev) => prev.filter((k) => k !== key));
      if (key === 'barcode') setBarcodeMismatchConfirmed(false);
    }
    setPendingRescanDiffs((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function updateFieldValue(key: ScannedFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
    setManuallyEditedKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    if (
      key === 'barcode' ||
      key === 'mrp' ||
      key === 'strength' ||
      key === 'manufacturing_date' ||
      key === 'expiry_date'
    ) {
      // Clear stale scan-time validation messages so live revalidation is the single source of truth
      setValidationMap((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setFieldNotes((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (key === 'barcode') {
      setBarcodeMismatchConfirmed(false);
      const nextCheck = value.trim() ? validateBarcodeCheckDigit(value) : null;
      if (nextCheck && !nextCheck.valid) {
        setConfirmedKeys((prev) => prev.filter((k) => k !== 'barcode'));
      }
    }
    setFinalConfirmed(false);
    setSaveError(null);
  }

  function selectDuplicateForBatch(match: ScanDuplicateMatch) {
    setSaveMode('add_batch');
    setSelectedMedicineId(match.medicineId);
    setCreateNewReason('');
    setSaveError(null);
  }

  function clearDuplicateSelection() {
    setSaveMode('new_medicine_and_batch');
    setSelectedMedicineId(null);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);

    if (unconfirmedConflicts.length > 0) {
      setSaveError(
        `Please resolve and confirm ${unconfirmedConflicts.length} conflicting field${
          unconfirmedConflicts.length === 1 ? '' : 's'
        } before saving.`
      );
      return;
    }

    if (unconfirmedLowFields.length > 0) {
      setSaveError(
        `Please tick Confirm on ${unconfirmedLowFields.length} highlighted field${
          unconfirmedLowFields.length === 1 ? '' : 's'
        } before saving.`
      );
      return;
    }

    if (unconfirmedDerivedDateFields.length > 0) {
      setSaveError(
        `Please confirm ${unconfirmedDerivedDateFields.length} month/year-derived date${
          unconfirmedDerivedDateFields.length === 1 ? '' : 's'
        } before saving.`
      );
      return;
    }

    if (barcodeMismatchNeedsAck) {
      setSaveError(BARCODE_CHECK_DIGIT_ERROR_MESSAGE);
      return;
    }

    if (!finalConfirmed) {
      setSaveError('Please tick the final confirmation box after checking the values against the photos.');
      return;
    }

    if (saveMode === 'add_batch' && !selectedMedicineId) {
      setSaveError('Select an existing medicine to add this batch to, or choose Create as new medicine.');
      return;
    }

    if (saveMode === 'new_medicine_and_batch' && !values.medicine_name.trim()) {
      setSaveError('Medicine name is required.');
      return;
    }

    if (requiresDuplicateReason && createNewReason.trim().length < 5) {
      setSaveError('Explain briefly why you are creating a new medicine instead of adding a batch to the existing match (at least 5 characters).');
      return;
    }

    if (!values.batch_number.trim()) {
      setSaveError('Batch number is required.');
      return;
    }

    if (!values.expiry_date.trim()) {
      setSaveError('Expiry date is required.');
      return;
    }

    if (liveDateCheck.errors.length > 0) {
      setSaveError(liveDateCheck.errors[0]);
      return;
    }

    if (!liveMrpCheck.ok) {
      setSaveError(liveMrpCheck.error ?? 'Enter a valid MRP amount.');
      return;
    }

    if (saveMode === 'new_medicine_and_batch' && values.barcode.trim()) {
      const barcodeDbCheck = normalizeBarcodeGtinForDb(values.barcode);
      if (!barcodeDbCheck.ok) {
        setSaveError(barcodeDbCheck.error);
        return;
      }
    }

    const qtyTrimmed = quantity.trim();
    if (!qtyTrimmed || !/^\d+$/.test(qtyTrimmed)) {
      setSaveError('Enter the physical stock quantity manually as a whole number (0 or more).');
      return;
    }

    const effectiveSource =
      scanMeta?.source === 'scan' && scanSessionToken ? 'scan' : 'manual_after_scan';

    setSaving(true);
    try {
      const res = await apiRequest<SaveApiResponse>(
        `/api/admin/pharmacies/${pharmacyId}/medicines/scan/save`,
        {
          method: 'POST',
          accessToken,
          body: {
            mode: saveMode,
            medicineId: saveMode === 'add_batch' ? selectedMedicineId : undefined,
            medicine_name: values.medicine_name.trim(),
            brand_name: values.brand_name.trim() || null,
            generic_name: values.generic_name.trim() || null,
            salt_composition: values.salt_composition.trim() || null,
            manufacturer_name: values.manufacturer_name.trim() || null,
            strength: values.strength.trim() || null,
            dosage_form: values.dosage_form.trim() || null,
            pack_size: values.pack_size.trim() || null,
            mrp: values.mrp.trim() || null,
            batch_number: values.batch_number.trim(),
            manufacturing_date: values.manufacturing_date.trim() || null,
            expiry_date: values.expiry_date.trim(),
            barcode: saveMode === 'new_medicine_and_batch' ? values.barcode.trim() || null : null,
            quantity: Number(qtyTrimmed),
            show_publicly: saveMode === 'new_medicine_and_batch' ? includeInNextPublish : undefined,
            scanSessionToken: effectiveSource === 'scan' ? scanSessionToken : undefined,
            lowConfidenceConfirmed: true,
            unconfirmedLowConfidenceCount: unconfirmedLowFields.length,
            confirmedFields: confirmedKeys.filter((k) => visibleLowConfidenceKeys.includes(k)),
            confirmedConflictFields: confirmedConflictKeys.filter((k) => visibleConflictKeys.includes(k)),
            confirmedDerivedDateFields: Array.from(
              new Set([
                ...confirmedDerivedDateKeys.filter((k) => visibleDerivedDateKeys.includes(k)),
                ...confirmedKeys.filter((k) => visibleDerivedDateKeys.includes(k)),
              ])
            ),
            barcodeMismatchAcknowledged:
              liveBarcodeCheck && !liveBarcodeCheck.valid
                ? barcodeMismatchConfirmed || confirmedKeys.includes('barcode')
                : false,
            createNewReason: requiresDuplicateReason ? createNewReason.trim() : undefined,
            source: effectiveSource,
          },
        }
      );

      if (res.mode === 'add_batch') {
        onSaved(
          `Added batch "${res.batch.batch_number}" (qty ${res.batch.quantity}) to "${
            res.medicineName ?? selectedMatch?.medicineName ?? 'existing medicine'
          }". It will affect the public website only after your next weekly publish.`
        );
      } else {
        onSaved(
          `Saved "${res.medicine?.medicine_name ?? values.medicine_name.trim()}" with batch "${
            res.batch.batch_number
          }" as a private draft. It appears on the public website only after your next weekly publish.`
        );
      }
      onClose();
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'Unable to save scanned medicine.');
    } finally {
      setSaving(false);
    }
  }

  function renderFieldWrapper(
    key: ScannedFieldKey,
    input: React.ReactNode,
    options: { required?: boolean; helper?: React.ReactNode; colSpan?: boolean } = {}
  ) {
    const isConflict = visibleConflictKeys.includes(key);
    const isConflictConfirmed = confirmedConflictKeys.includes(key);
    const conflictOptions = conflictValuesMap[key] ?? [];
    const isDerivedDate = visibleDerivedDateKeys.includes(key);
    const isDerivedConfirmed =
      confirmedDerivedDateKeys.includes(key) || confirmedKeys.includes(key);
    const isLow = visibleLowConfidenceKeys.includes(key);
    const isConfirmed = confirmedKeys.includes(key);
    const confidence = confidenceMap[key];
    const sourceImage = sourceImageMap[key];
    const validation = validationMap[key];
    const rawPrinted = rawPrintedMap[key];
    const note = fieldNotes[key];
    const labelText = saveMode === 'add_batch' && key === 'mrp' ? 'Batch MRP (₹)' : FIELD_LABELS[key];

    const isBarcodeInvalidLive = key === 'barcode' && Boolean(liveBarcodeCheck && !liveBarcodeCheck.valid);
    const isMrpInvalidLive = key === 'mrp' && !liveMrpCheck.ok;
    const isStrengthWarnLive =
      key === 'strength' && Boolean(liveStrengthCheck && !liveStrengthCheck.valid);
    const isLiveValidatedField =
      key === 'barcode' || key === 'mrp' || key === 'strength' || isDerivedDate;

    const borderClass =
      (isConflict && !isConflictConfirmed) || isBarcodeInvalidLive || isMrpInvalidLive
        ? 'border-[#DC2626] bg-[#FEF2F2]'
        : isLow && !isConfirmed
          ? 'border-[#D97706] bg-[#FFFBEB]'
          : isDerivedDate && !isDerivedConfirmed
            ? 'border-[#93C5FD] bg-[#EFF6FF]'
            : (isLow && isConfirmed) ||
                (isConflict && isConflictConfirmed) ||
                (isDerivedDate && isDerivedConfirmed)
              ? 'border-[#16A34A]/60 bg-[#F0FDF4]'
              : isStrengthWarnLive
                ? 'border-[#D97706] bg-[#FFFBEB]'
                : 'border-[#E2E0D6] bg-white';

    // Suppress duplicate scan-time validation/note copy when live validation or derived-date UI already renders it.
    const showStaticValidation =
      Boolean(validation && validation.message) && !isLiveValidatedField;
    const showNote =
      Boolean(note) &&
      !isDerivedDate &&
      !(key === 'barcode' && liveBarcodeCheck) &&
      !(key === 'mrp' && !liveMrpCheck.ok) &&
      !(key === 'strength' && liveStrengthCheck) &&
      note !== validation?.message;

    const showStandaloneBarcodeAck =
      isBarcodeInvalidLive && !isConflict && !(isLow && !isConfirmed);

    return (
      <div className={`rounded-lg border p-2.5 transition-colors ${options.colSpan ? 'sm:col-span-2' : ''} ${borderClass}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <label htmlFor={`scan-field-${key}`} className="text-xs font-medium text-[#17211C]">
              {labelText}
              {options.required && <span className="ml-0.5 text-[#991B1B]">*</span>}
            </label>
            {confidence && confidence !== 'none' && (
              <span
                title="Extraction confidence: how clearly the text was read from the photo"
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  confidence === 'high'
                    ? 'bg-[#DCFCE7] text-[#14532D]'
                    : confidence === 'medium'
                      ? 'bg-[#DBEAFE] text-[#1E3A8A]'
                      : 'bg-[#FEF3C7] text-[#92400E]'
                }`}
              >
                Confidence: {confidence === 'high' ? 'High' : confidence === 'medium' ? 'Medium' : 'Low'}
              </span>
            )}
            {isDerivedDate && (
              <span
                title="Only month and year were printed on the pack; day was derived by rule"
                className="rounded border border-[#93C5FD] bg-[#DBEAFE] px-1.5 py-0.5 text-[10px] font-semibold text-[#1E3A8A]"
              >
                Month/year-derived
              </span>
            )}
            {sourceImage && (
              <span className="rounded bg-[#F3F1EA] px-1.5 py-0.5 text-[10px] text-[#43524A]">
                From: {sourceImage}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isConflict && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#991B1B]">
                <input
                  type="checkbox"
                  checked={isConflictConfirmed}
                  onChange={() => toggleConfirmConflict(key)}
                  className="h-3.5 w-3.5 rounded border-[#DC2626] text-[#143A2E] focus:ring-[#0E6F56]"
                />
                {isConflictConfirmed ? 'Conflict resolved' : 'Confirm conflict'}
              </label>
            )}
            {!isConflict && isLow && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#92400E]">
                <input
                  type="checkbox"
                  checked={isConfirmed}
                  onChange={() => toggleConfirmField(key)}
                  className="h-3.5 w-3.5 rounded border-[#D97706] text-[#143A2E] focus:ring-[#0E6F56]"
                />
                {isConfirmed ? 'Confirmed' : 'Check & confirm'}
              </label>
            )}
            {!isConflict && !isLow && isDerivedDate && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#1E3A8A]">
                <input
                  type="checkbox"
                  checked={isDerivedConfirmed}
                  onChange={() => toggleConfirmDerivedDate(key)}
                  className="h-3.5 w-3.5 rounded border-[#2563EB] text-[#143A2E] focus:ring-[#0E6F56]"
                />
                {isDerivedConfirmed ? 'Derived date confirmed' : 'Confirm derived date'}
              </label>
            )}
            {showStandaloneBarcodeAck && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#991B1B]">
                <input
                  type="checkbox"
                  checked={barcodeMismatchConfirmed || confirmedKeys.includes('barcode')}
                  onChange={(e) => {
                    setBarcodeMismatchConfirmed(e.target.checked);
                    setFinalConfirmed(false);
                  }}
                  className="h-3.5 w-3.5 rounded border-[#DC2626] text-[#143A2E] focus:ring-[#0E6F56]"
                />
                {barcodeMismatchConfirmed || confirmedKeys.includes('barcode')
                  ? 'Mismatch acknowledged'
                  : 'Acknowledge mismatch'}
              </label>
            )}
          </div>
        </div>

        {/* Cross-image conflict choices */}
        {isConflict && conflictOptions.length > 0 && (
          <div className="mt-2 space-y-1.5 rounded-md border border-[#FECACA] bg-white p-2">
            <p className="text-[11px] font-semibold text-[#991B1B]">
              Photos show conflicting values — choose the one printed on this pack:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {conflictOptions.map((opt, idx) => (
                <button
                  key={`${key}-opt-${idx}`}
                  type="button"
                  onClick={() => applyConflictChoice(key, opt.value)}
                  className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                    values[key] === opt.value
                      ? 'border-[#143A2E] bg-[#143A2E] text-white'
                      : 'border-[#DC2626]/40 bg-[#FEF2F2] text-[#991B1B] hover:bg-[#FEE2E2]'
                  }`}
                >
                  Use “{opt.value}”{opt.sourceImage ? ` (${opt.sourceImage})` : ''}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="mt-1.5">{input}</div>
        {rawPrinted && rawPrinted !== values[key] && !isDerivedDate && (
          <p className="mt-1 text-[11px] text-[#606F66]">
            Printed on pack: <span className="font-mono">{rawPrinted}</span>
          </p>
        )}
        {isDerivedDate && (
          <p className="mt-1 text-[11px] text-[#1E3A8A]">
            {rawPrinted && (
              <>
                Printed on pack: <span className="font-mono font-medium">{rawPrinted}</span>
                {values[key] ? ' · ' : ''}
              </>
            )}
            {values[key] && (
              <>
                Derived date: <span className="font-mono font-semibold">{formatIsoToDdMmYyyy(values[key])}</span>{' '}
                ({key === 'expiry_date' ? 'last day of month' : 'first day of month'} — not an exact printed date)
              </>
            )}
          </p>
        )}
        {showStaticValidation && validation?.message && (
          <p
            className={`mt-1 inline-flex items-start gap-1 text-[11px] font-medium ${
              validation.status === 'valid'
                ? 'text-[#14532D]'
                : validation.status === 'invalid'
                  ? 'text-[#991B1B]'
                  : 'text-[#92400E]'
            }`}
          >
            {validation.status === 'invalid' && (
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>
              {validation.status === 'invalid' ? 'Validation error: ' : ''}
              {validation.message}
            </span>
          </p>
        )}
        {showNote && (
          <p className={`mt-1 text-[11px] ${isLow && !isConfirmed ? 'text-[#92400E]' : 'text-[#43524A]'}`}>
            {note}
          </p>
        )}
        {options.helper}
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-medicine-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#17211C]/50 p-2 sm:p-4"
    >
      <div className="flex max-h-[95vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#E2E0D6] bg-[#FAF9F6] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E0D6] bg-white px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <ScanLine className="h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
              <h3
                id="scan-medicine-title"
                className="font-display text-lg font-semibold leading-tight text-[#17211C]"
              >
                Scan medicine
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-[#606F66]">
              {step === 'photos'
                ? 'Take or upload front and back pack photos. Read values beside the photos, confirm, then enter stock quantity.'
                : 'Check every value against the pack photos before saving. Nothing goes public until your weekly publish.'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close scanner"
            onClick={() => !scanning && !saving && onClose()}
            className="shrink-0 rounded-md p-1.5 text-[#606F66] hover:bg-[#F3F1EA]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          className="hidden"
          onChange={handleFileInput}
        />
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="hidden"
          onChange={handleFileInput}
        />

        {step === 'photos' ? (
          /* ---------------- STEP 1: PHOTO CAPTURE / UPLOAD ---------------- */
          <div className="overflow-y-auto p-4 sm:p-6">
            <div className="mx-auto max-w-2xl space-y-4">
              {/* Privacy & free-tier note */}
              <div className="flex items-start gap-2.5 rounded-lg border border-[#D4DFD9] bg-[#EEF4F1] px-3.5 py-3 text-xs text-[#143A2E]">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F56]" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-medium">Photos stay private and are never saved.</p>
                  <p className="text-[#365347]">
                    Location/EXIF data is removed on our server before reading, and photos are cleared when you close this window.
                    Controlled testing currently uses the free AI tier, where inputs may improve Google products—switch to a paid tier before scanning real pharmacy customer data in production. Frame only the medicine pack, never patients or prescriptions.
                  </p>
                </div>
              </div>

              {/* Camera & Upload controls */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={photos.length >= MAX_SCAN_PHOTOS || scanning}
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#143A2E] px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:opacity-50"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  Take photo
                </button>
                <button
                  type="button"
                  disabled={photos.length >= MAX_SCAN_PHOTOS || scanning}
                  onClick={() => uploadInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#CBC8BC] bg-white px-4 py-3 text-sm font-medium text-[#17211C] transition-colors hover:bg-[#F3F1EA] disabled:opacity-50"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  Upload photos
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                    hasFrontAndBack.ok || !hasFrontAndBack.missing.includes('front')
                      ? 'bg-[#DCFCE7] text-[#14532D]'
                      : 'bg-[#FEF3C7] text-[#92400E]'
                  }`}
                >
                  {hasFrontAndBack.ok || !hasFrontAndBack.missing.includes('front') ? 'Front: added' : 'Front: required'}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                    hasFrontAndBack.ok || !hasFrontAndBack.missing.includes('back')
                      ? 'bg-[#DCFCE7] text-[#14532D]'
                      : 'bg-[#FEF3C7] text-[#92400E]'
                  }`}
                >
                  {hasFrontAndBack.ok || !hasFrontAndBack.missing.includes('back') ? 'Back: added' : 'Back: required'}
                </span>
                <span className="text-[#606F66]">
                  Up to {MAX_SCAN_PHOTOS} JPEG, PNG, or WebP photos (max 5 MB each).
                </span>
              </div>

              {photoError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]"
                >
                  {photoError}
                </div>
              )}

              {/* Photo grid */}
              {photos.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {photos.map((photo, idx) => (
                    <div
                      key={photo.id}
                      className="flex flex-col overflow-hidden rounded-xl border border-[#E2E0D6] bg-white"
                    >
                      <div className="relative h-44 bg-[#F3F1EA]">
                        <img
                          src={photo.previewUrl}
                          alt={photo.label}
                          className="h-full w-full object-contain"
                        />
                        <button
                          type="button"
                          aria-label={`Remove ${photo.label}`}
                          onClick={() => removePhoto(photo.id)}
                          className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E2E0D6] bg-white/95 text-[#991B1B] shadow-sm hover:bg-[#FEF2F2]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-[#E2E0D6] px-3 py-2">
                        <select
                          aria-label={`Label for photo ${idx + 1}`}
                          value={LABEL_OPTIONS.includes(photo.label) ? photo.label : 'Close-up'}
                          onChange={(e) => updatePhotoLabel(photo.id, e.target.value)}
                          className="min-w-0 flex-1 rounded border border-[#E2E0D6] bg-[#FAF9F6] px-1.5 py-1 text-xs font-medium text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                        >
                          {LABEL_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                        <span className="shrink-0 font-mono text-[11px] text-[#606F66]">
                          {formatBytes(photo.file.size)}
                        </span>
                      </div>
                      {photo.qualityWarning && (
                        <div className="flex items-start gap-1.5 border-t border-[#FCD34D] bg-[#FFFBEB] px-3 py-1.5 text-[11px] text-[#92400E]">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>
                            <span className="font-semibold">Image quality:</span> {photo.qualityWarning}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Live scan progress */}
              {scanning && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-3 rounded-lg border border-[#D4DFD9] bg-white px-4 py-3 text-xs text-[#143A2E]"
                >
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0E6F56]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {scanStage === 'resizing'
                        ? 'Preparing photos…'
                        : scanElapsedSec >= 25
                          ? 'Still reading — trying once more automatically…'
                          : `Reading ${photos.length} photo${photos.length === 1 ? '' : 's'}…`}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#606F66]">
                      Keep this window open while we read the pack print.
                    </p>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-col-reverse gap-2 border-t border-[#E2E0D6] pt-4 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={skipToManual}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-50"
                >
                  Skip AI & enter manually
                </button>
                <button
                  type="button"
                  disabled={!hasFrontAndBack.ok || scanning}
                  onClick={runAiScan}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0E6F56] px-5 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0A5743] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {scanning ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      {scanStage === 'resizing' ? 'Preparing photos…' : 'Reading pack…'}
                    </>
                  ) : !hasFrontAndBack.ok ? (
                    'Add Front & Back photos to scan'
                  ) : (
                    <>
                      <ScanLine className="h-4 w-4" aria-hidden="true" />
                      Read pack with AI ({photos.length})
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* ---------------- STEP 2: REVIEW BESIDE PHOTOS ---------------- */
          <form onSubmit={handleSave} className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden">
            {/* Photos Column */}
            <aside className="flex flex-col border-b border-[#E2E0D6] bg-white p-3 sm:p-4 lg:col-span-5 lg:overflow-y-auto lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-[#43524A]">
                  Pack photos ({photos.length}/{MAX_SCAN_PHOTOS})
                </h4>
                <div className="flex items-center gap-1.5">
                  {photos.length < MAX_SCAN_PHOTOS && (
                    <>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => cameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-md border border-[#CBC8BC] bg-white px-2 py-1 text-[11px] font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                      >
                        <Camera className="h-3 w-3" aria-hidden="true" />
                        Camera
                      </button>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => uploadInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-md border border-[#CBC8BC] bg-white px-2 py-1 text-[11px] font-medium text-[#17211C] hover:bg-[#F3F1EA]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        Add
                      </button>
                    </>
                  )}
                </div>
              </div>

              {activePhoto ? (
                <>
                  <div className="mt-2.5 overflow-hidden rounded-lg border border-[#E2E0D6] bg-[#F3F1EA]">
                    <img
                      src={activePhoto.previewUrl}
                      alt={activePhoto.label}
                      className="max-h-56 w-full object-contain lg:max-h-[420px]"
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-[#606F66]">
                    <span className="truncate font-medium text-[#17211C]">{activePhoto.label}</span>
                    <button
                      type="button"
                      onClick={() => removePhoto(activePhoto.id)}
                      className="inline-flex items-center gap-1 text-[#991B1B] hover:underline"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Remove
                    </button>
                  </div>
                  {activePhoto.qualityWarning && missingCloseUpFields.length === 0 && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-md border border-[#FCD34D] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#92400E]">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>
                        <span className="font-semibold">Image quality:</span> {activePhoto.qualityWarning}
                      </span>
                    </div>
                  )}
                  <div className="mt-2.5 flex gap-2 overflow-x-auto pb-1">
                    {photos.map((photo) => (
                      <button
                        key={photo.id}
                        type="button"
                        onClick={() => setActivePhotoId(photo.id)}
                        className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-md border-2 transition-colors ${
                          activePhoto.id === photo.id ? 'border-[#0E6F56]' : 'border-[#E2E0D6] opacity-75 hover:opacity-100'
                        }`}
                      >
                        <img src={photo.previewUrl} alt={photo.label} className="h-full w-full object-cover" />
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="mt-3 rounded-lg border border-dashed border-[#CBC8BC] bg-[#FAF9F6] p-6 text-center text-xs text-[#606F66]">
                  No photos attached. Add a front/back photo above or continue entering details manually.
                </div>
              )}

              {scanning && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-3 flex items-center gap-2 rounded-lg border border-[#D4DFD9] bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#143A2E]"
                >
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0E6F56]" aria-hidden="true" />
                  <span>
                    {scanStage === 'resizing'
                      ? 'Preparing photos…'
                      : scanElapsedSec >= 25
                        ? 'Still reading — trying once more automatically…'
                        : 'Reading pack photos…'}
                  </span>
                </div>
              )}

              {photos.length > 0 && (
                <button
                  type="button"
                  disabled={scanning || !hasFrontAndBack.ok}
                  onClick={runAiScan}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 text-xs font-medium text-[#17211C] hover:bg-[#F3F1EA] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {scanning ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Re-reading…
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      {scanError ? 'Retry AI scan' : 'Re-scan photos'}
                    </>
                  )}
                </button>
              )}
            </aside>

            {/* Editable Review Form Column */}
            <div className="space-y-4 p-4 sm:p-5 lg:col-span-7 lg:overflow-y-auto">
              {/* AI failure banner (photos kept!) */}
              {scanError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-3 text-xs text-[#991B1B]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">AI scan could not finish — your photos are kept.</p>
                    <p className="mt-0.5">{scanError}</p>
                  </div>
                </div>
              )}

              {!scanError && scanMeta?.source === 'scan' && !scanMeta.hasVisibleText && (
                <div className="rounded-lg border border-[#FCD34D] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]">
                  No clear text could be read from these photos. Try closer lighting or type the details below.
                </div>
              )}

              {/* Close-up prompt when batch, expiry, or MRP could not be read */}
              {!scanError && scanMeta?.source === 'scan' && missingCloseUpFields.length > 0 && (
                <div
                  role="note"
                  className="flex flex-col gap-2.5 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3.5 py-3 text-xs text-[#92400E] sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">
                        Image quality warning: could not read {missingCloseUpFields.map((k) => FIELD_LABELS[k]).join(', ')}.
                      </p>
                      <p className="mt-0.5 text-[11px]">
                        Add a closer photo of the strip edge or back where they are printed (even light, no glare), then tap <span className="font-semibold">Re-scan photos</span>.
                      </p>
                    </div>
                  </div>
                  {photos.length < MAX_SCAN_PHOTOS && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => cameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-md border border-[#D97706] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#92400E] hover:bg-[#FEF3C7]"
                      >
                        <Camera className="h-3 w-3" aria-hidden="true" />
                        Add close-up
                      </button>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => uploadInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-md border border-[#D97706]/60 bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#92400E] hover:bg-[#FEF3C7]"
                      >
                        <Upload className="h-3 w-3" aria-hidden="true" />
                        Upload
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* AI-requested extra close-up suggestions (deduplicated against missing close-up fields) */}
              {!scanError && deduplicatedExtraPhotos.length > 0 && (
                <div className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E3A8A]">
                  <p className="font-semibold">Image quality suggestion — optional closer photos:</p>
                  <ul className="mt-1 space-y-1 text-[11px]">
                    {deduplicatedExtraPhotos.map((req, idx) => (
                      <li key={`extra-${idx}`}>
                        <span className="font-semibold">{req.label}:</span> {req.reason}
                      </li>
                    ))}
                  </ul>
                  {photos.length < MAX_SCAN_PHOTOS && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => cameraInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded border border-[#1E3A8A]/40 bg-white px-2 py-1 text-[11px] font-medium text-[#1E3A8A] hover:bg-[#DBEAFE]"
                      >
                        <Camera className="h-3 w-3" aria-hidden="true" />
                        Take extra photo
                      </button>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() => uploadInputRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded border border-[#1E3A8A]/40 bg-white px-2 py-1 text-[11px] font-medium text-[#1E3A8A] hover:bg-[#DBEAFE]"
                      >
                        <Upload className="h-3 w-3" aria-hidden="true" />
                        Upload extra photo
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Safe Re-scan Merge Diff Banner (preserves manual edits!) */}
              {hasPendingRescanDiffs && (
                <div className="rounded-lg border border-[#D4DFD9] bg-[#EEF4F1] p-3 text-xs text-[#143A2E]">
                  <p className="font-semibold">
                    Your manual edits were kept after re-scanning. Choose whether to replace any field below:
                  </p>
                  <div className="mt-2 space-y-2">
                    {(Object.keys(pendingRescanDiffs) as ScannedFieldKey[]).map((key) => {
                      const diff = pendingRescanDiffs[key];
                      if (!diff) return null;
                      return (
                        <div
                          key={`diff-${key}`}
                          className="flex flex-col gap-2 rounded-md border border-[#D4DFD9] bg-white p-2 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 text-[11px]">
                            <p className="font-semibold text-[#17211C]">{FIELD_LABELS[key]}</p>
                            <p className="text-[#43524A]">
                              Yours: <span className="font-mono">{diff.current || '(blank)'}</span> · New scan:{' '}
                              <span className="font-mono text-[#0E6F56]">{diff.scanned}</span>
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-1.5">
                            <button
                              type="button"
                              onClick={() => applyPendingDiff(key, false)}
                              className="rounded border border-[#CBC8BC] bg-white px-2 py-1 text-[11px] font-medium text-[#43524A] hover:bg-[#F3F1EA]"
                            >
                              Keep mine
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPendingDiff(key, true)}
                              className="rounded bg-[#0E6F56] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#0A5743]"
                            >
                              Use new
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Duplicate Detection Panel */}
              {(duplicates.length > 0 || duplicateCheckLoading || duplicateCheckError) && (
                <div className="rounded-xl border border-[#CBD5E1] bg-white p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-[#17211C]">
                      Existing medicine check
                    </h4>
                    {duplicateCheckLoading && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#606F66]">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        Checking…
                      </span>
                    )}
                    {saveMode === 'add_batch' && (
                      <button
                        type="button"
                        onClick={clearDuplicateSelection}
                        className="text-[11px] font-medium text-[#0E6F56] hover:underline"
                      >
                        Create as new medicine instead
                      </button>
                    )}
                  </div>

                  {duplicateCheckError && (
                    <p className="mt-1.5 text-[11px] text-[#991B1B]">{duplicateCheckError}</p>
                  )}

                  {duplicates.length > 0 && (
                    <div className="mt-2.5 space-y-2">
                      {duplicates.map((match) => {
                        const isSelected = saveMode === 'add_batch' && selectedMedicineId === match.medicineId;
                        return (
                          <div
                            key={match.medicineId}
                            className={`rounded-lg border p-2.5 text-xs ${
                              isSelected ? 'border-[#0E6F56] bg-[#EEF4F1]' : 'border-[#E2E0D6] bg-[#FAF9F6]'
                            }`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0">
                                <p className="font-semibold text-[#17211C]">
                                  {match.medicineName}
                                  {match.isArchived && (
                                    <span className="ml-1.5 text-[10px] font-medium text-[#92400E]">(Archived)</span>
                                  )}
                                </p>
                                <p className="mt-0.5 text-[11px] text-[#606F66]">
                                  {[match.brandName, match.strength, match.dosageForm, match.packUnit]
                                    .filter(Boolean)
                                    .join(' · ') || 'Existing record'}
                                </p>
                                <p className="mt-1 text-[11px] text-[#43524A]">
                                  {match.reasons.join(' · ')}
                                </p>
                                {match.matchingBatch && (
                                  <p className="mt-1 inline-flex items-center gap-1 font-medium text-[#991B1B]">
                                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    Batch {match.matchingBatch.batchNumber} already exists (qty {match.matchingBatch.quantity}, exp {match.matchingBatch.expiryDate}).
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => selectDuplicateForBatch(match)}
                                className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[11px] font-medium ${
                                  isSelected
                                    ? 'bg-[#143A2E] text-white'
                                    : 'border border-[#0E6F56] bg-white text-[#0E6F56] hover:bg-[#EEF4F1]'
                                }`}
                              >
                                {isSelected ? (
                                  <span className="inline-flex items-center gap-1">
                                    <Check className="h-3 w-3" aria-hidden="true" />
                                    Adding batch here
                                  </span>
                                ) : (
                                  'Add batch to this'
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {requiresDuplicateReason && (
                    <div className="mt-3 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] p-2.5">
                      <label htmlFor="scan-create-new-reason" className="block text-[11px] font-semibold text-[#92400E]">
                        Reason for creating a new medicine <span className="text-[#991B1B]">*</span>
                      </label>
                      <p className="mt-0.5 text-[10px] text-[#92400E]">
                        A strong match already exists. Choose &ldquo;Add batch to this&rdquo; above, or explain why this pack needs a separate medicine record.
                      </p>
                      <textarea
                        id="scan-create-new-reason"
                        rows={2}
                        required
                        value={createNewReason}
                        onChange={(e) => {
                          setCreateNewReason(e.target.value);
                          setSaveError(null);
                        }}
                        placeholder="e.g. Different pack size (15 tablets vs 10 tablets)"
                        className="mt-1.5 w-full rounded-md border border-[#D97706] bg-white px-2.5 py-1.5 text-xs text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Compact legend distinguishing the 3 feedback categories */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-[#E2E0D6] bg-white px-3 py-2 text-[11px] text-[#43524A]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-semibold text-[#14532D]">
                    High / Med / Low
                  </span>
                  <span>Extraction confidence</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                  <span>Image quality warning (non-blocking)</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 text-[#DC2626]" aria-hidden="true" />
                  <span>Format or validation error</span>
                </span>
              </div>

              {/* Cross-image conflict summary notice */}
              {unconfirmedConflicts.length > 0 && (
                <div role="alert" className="rounded-lg border border-[#DC2626] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]">
                  <span className="font-semibold">
                    Validation error: {unconfirmedConflicts.length} conflicting field{unconfirmedConflicts.length === 1 ? '' : 's'} across photos.
                  </span>{' '}
                  Pick the exact value printed on the pack and tick <span className="font-semibold">Confirm conflict</span>.
                </div>
              )}

              {/* Low extraction confidence summary notice (non-overlapping with conflicts/derived dates) */}
              {unconfirmedLowOnlyFields.length > 0 && (
                <div className="rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]">
                  <span className="font-semibold">
                    Low confidence: {unconfirmedLowOnlyFields.length} field{unconfirmedLowOnlyFields.length === 1 ? '' : 's'} need verification.
                  </span>{' '}
                  Compare with the photos and tick <span className="font-semibold">Check & confirm</span> on each.
                </div>
              )}

              {/* Month/year-derived date confirmation count (details stay inside each field card — no duplication) */}
              {unconfirmedDerivedDateFields.length > 0 && (
                <div className="rounded-lg border border-[#93C5FD] bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E3A8A]">
                  <span className="font-semibold">
                    {unconfirmedDerivedDateFields.length} month/year-derived date{unconfirmedDerivedDateFields.length === 1 ? '' : 's'} need confirmation.
                  </span>{' '}
                  Review the printed text and derived date below, then tick confirm on each.
                </div>
              )}

              {/* Medicine Details (read-only summary when adding batch to existing) */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-[#43524A]">
                    {saveMode === 'add_batch' ? 'Existing medicine (kept unchanged)' : 'Medicine details'}
                  </h4>
                  {saveMode === 'add_batch' && (
                    <button
                      type="button"
                      onClick={clearDuplicateSelection}
                      className="text-[11px] font-medium text-[#0E6F56] hover:underline"
                    >
                      Create as new medicine instead
                    </button>
                  )}
                </div>

                {saveMode === 'add_batch' && selectedMatch ? (
                  <div className="rounded-xl border border-[#D4DFD9] bg-[#EEF4F1] p-3.5 text-xs text-[#17211C]">
                    <p className="font-display text-sm font-semibold text-[#143A2E]">
                      {selectedMatch.medicineName}
                    </p>
                    <p className="mt-1 text-[11px] text-[#365347]">
                      {[
                        selectedMatch.brandName ? `Brand: ${selectedMatch.brandName}` : null,
                        selectedMatch.genericName ? `Salt: ${selectedMatch.genericName}` : null,
                        selectedMatch.strength,
                        selectedMatch.dosageForm,
                        selectedMatch.packUnit,
                        selectedMatch.mrp !== null ? `Saved MRP: ₹${selectedMatch.mrp}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <p className="mt-1.5 text-[11px] text-[#43524A]">
                      Only the batch details and quantity below will be added.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {renderFieldWrapper(
                      'medicine_name',
                      <input
                        id="scan-field-medicine_name"
                        type="text"
                        required
                        value={values.medicine_name}
                        onChange={(e) => updateFieldValue('medicine_name', e.target.value)}
                        placeholder="Leave blank if unreadable — type from pack"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />,
                      { required: true, colSpan: true }
                    )}
                    {renderFieldWrapper(
                      'brand_name',
                      <input
                        id="scan-field-brand_name"
                        type="text"
                        value={values.brand_name}
                        onChange={(e) => updateFieldValue('brand_name', e.target.value)}
                        placeholder="Trade name, e.g. Azithral, Omez (not company)"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    )}
                    {renderFieldWrapper(
                      'generic_name',
                      <input
                        id="scan-field-generic_name"
                        type="text"
                        value={values.generic_name}
                        onChange={(e) => updateFieldValue('generic_name', e.target.value)}
                        placeholder="Generic name only, e.g. Omeprazole"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    )}
                    {renderFieldWrapper(
                      'salt_composition',
                      <input
                        id="scan-field-salt_composition"
                        type="text"
                        value={values.salt_composition}
                        onChange={(e) => updateFieldValue('salt_composition', e.target.value)}
                        placeholder="e.g. Amoxycillin 500 mg + Clavulanic Acid 125 mg"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />,
                      {
                        colSpan: true,
                        helper: (
                          <p className="mt-1 text-[10px] text-[#606F66]">
                            Kept separate from Generic name and saved on the medicine record.
                          </p>
                        ),
                      }
                    )}
                    {renderFieldWrapper(
                      'manufacturer_name',
                      <input
                        id="scan-field-manufacturer_name"
                        type="text"
                        value={values.manufacturer_name}
                        onChange={(e) => updateFieldValue('manufacturer_name', e.target.value)}
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    )}
                    {renderFieldWrapper(
                      'strength',
                      <input
                        id="scan-field-strength"
                        type="text"
                        value={values.strength}
                        onChange={(e) => updateFieldValue('strength', e.target.value)}
                        placeholder="e.g. 500 mg"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />,
                      {
                        helper:
                          liveStrengthCheck && !liveStrengthCheck.valid ? (
                            <p className="mt-1 inline-flex items-start gap-1 text-[11px] font-medium text-[#92400E]">
                              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>Format check: {liveStrengthCheck.message}</span>
                            </p>
                          ) : undefined,
                      }
                    )}
                    {renderFieldWrapper(
                      'dosage_form',
                      <input
                        id="scan-field-dosage_form"
                        type="text"
                        value={values.dosage_form}
                        onChange={(e) => updateFieldValue('dosage_form', e.target.value)}
                        placeholder="e.g. Gastro-resistant Capsules"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    )}
                    {renderFieldWrapper(
                      'pack_size',
                      <input
                        id="scan-field-pack_size"
                        type="text"
                        value={values.pack_size}
                        onChange={(e) => updateFieldValue('pack_size', e.target.value)}
                        placeholder="e.g. 10 Tablets"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />
                    )}
                  </div>
                )}
              </div>

              {/* Batch & Pack Codes */}
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#43524A]">
                  {saveMode === 'add_batch'
                    ? 'New batch details (private)'
                    : 'Batch & printed pack details (private)'}
                </h4>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {renderFieldWrapper(
                    'batch_number',
                    <input
                      id="scan-field-batch_number"
                      type="text"
                      required
                      value={values.batch_number}
                      onChange={(e) => updateFieldValue('batch_number', e.target.value)}
                      className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                    />,
                    { required: true }
                  )}
                  {renderFieldWrapper(
                    'mrp',
                    <input
                      id="scan-field-mrp"
                      type="text"
                      inputMode="decimal"
                      value={values.mrp}
                      onChange={(e) => updateFieldValue('mrp', e.target.value)}
                      placeholder="e.g. 42.50"
                      className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                    />,
                    {
                      helper: !liveMrpCheck.ok ? (
                        <p className="mt-1 inline-flex items-start gap-1 text-[11px] font-medium text-[#991B1B]">
                          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>Validation error: {liveMrpCheck.error}</span>
                        </p>
                      ) : undefined,
                    }
                  )}
                  {renderFieldWrapper(
                    'manufacturing_date',
                    <input
                      id="scan-field-manufacturing_date"
                      type="date"
                      value={values.manufacturing_date}
                      onChange={(e) => updateFieldValue('manufacturing_date', e.target.value)}
                      className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                    />,
                    {
                      helper: !visibleDerivedDateKeys.includes('manufacturing_date') ? (
                        <p className="mt-1 text-[10px] text-[#606F66]">
                          Month-only prints become the 1st of that month. Saved privately on the batch record.
                        </p>
                      ) : undefined,
                    }
                  )}
                  {renderFieldWrapper(
                    'expiry_date',
                    <input
                      id="scan-field-expiry_date"
                      type="date"
                      required
                      value={values.expiry_date}
                      onChange={(e) => updateFieldValue('expiry_date', e.target.value)}
                      className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                    />,
                    {
                      required: true,
                      helper: !visibleDerivedDateKeys.includes('expiry_date') ? (
                        <p className="mt-1 text-[10px] text-[#606F66]">
                          Month-only prints become the last day of that month.
                        </p>
                      ) : undefined,
                    }
                  )}
                  {saveMode === 'new_medicine_and_batch' &&
                    renderFieldWrapper(
                      'barcode',
                      <input
                        id="scan-field-barcode"
                        type="text"
                        inputMode="numeric"
                        value={values.barcode}
                        onChange={(e) => updateFieldValue('barcode', e.target.value)}
                        placeholder="EAN-13 / UPC-A digits"
                        className="w-full rounded-md border border-[#CBC8BC] bg-white px-2.5 py-1.5 font-mono text-sm text-[#17211C] focus:border-[#0E6F56] focus:outline-none"
                      />,
                      {
                        colSpan: true,
                        helper: (
                          <div className="mt-1 space-y-0.5">
                            {liveBarcodeCheck && (
                              <div
                                className={`flex items-start gap-1 text-[11px] font-medium ${
                                  liveBarcodeCheck.valid ? 'text-[#14532D]' : 'text-[#991B1B]'
                                }`}
                              >
                                {liveBarcodeCheck.valid ? (
                                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                ) : (
                                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                )}
                                <div>
                                  <p>
                                    {!liveBarcodeCheck.valid ? 'Validation error: ' : ''}
                                    {liveBarcodeCheck.message}
                                  </p>
                                  {!liveBarcodeCheck.valid && liveBarcodeCheck.detail && (
                                    <p className="mt-0.5 text-[10px] font-normal text-[#991B1B]/90">
                                      {liveBarcodeCheck.detail} Correct the digits to revalidate, or tick acknowledge to save unverified.
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}
                            <p className="text-[10px] text-[#606F66]">
                              Saved on the medicine record (8–14 digits only) to improve future duplicate detection.
                            </p>
                          </div>
                        ),
                      }
                    )}
                </div>

                {/* Date order errors / expiry warnings */}
                {liveDateCheck.errors.length > 0 && (
                  <div role="alert" className="mt-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs font-medium text-[#991B1B]">
                    {liveDateCheck.errors[0]}
                  </div>
                )}
                {liveDateCheck.warnings.map((w) => (
                  <div key={w} className="mt-2 rounded-lg border border-[#FCD34D] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
                    {w}
                  </div>
                ))}
              </div>

              {/* Manual Quantity — NEVER estimated */}
              <div className="rounded-xl border-2 border-[#143A2E]/25 bg-white p-3.5">
                <label htmlFor="scan-manual-qty" className="block text-xs font-semibold text-[#17211C]">
                  Physical stock quantity <span className="text-[#991B1B]">*</span>
                </label>
                <p className="mt-0.5 text-[11px] text-[#606F66]">
                  Never estimated from photos. Enter the exact count of packs or strips on your shelf.
                </p>
                <input
                  id="scan-manual-qty"
                  type="number"
                  min={0}
                  step={1}
                  required
                  value={quantity}
                  onChange={(e) => {
                    setQuantity(e.target.value);
                    setSaveError(null);
                  }}
                  placeholder="Enter count (e.g. 12)"
                  className="mt-2 w-full max-w-[200px] rounded-lg border border-[#CBC8BC] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17211C] focus:border-[#0E6F56] focus:outline-none focus:ring-2 focus:ring-[#0E6F56]/20"
                />
              </div>

              {/* Draft visibility note */}
              <div className="rounded-lg border border-[#E2E0D6] bg-white p-3.5 text-xs">
                {saveMode === 'new_medicine_and_batch' && (
                  <label className="mb-2 flex cursor-pointer items-center gap-2 font-medium text-[#17211C]">
                    <input
                      type="checkbox"
                      checked={includeInNextPublish}
                      onChange={(e) => setIncludeInNextPublish(e.target.checked)}
                      className="h-4 w-4 rounded border-[#CBC8BC] text-[#143A2E] focus:ring-[#0E6F56]"
                    />
                    Include in next weekly publish
                  </label>
                )}
                <p className="text-[#606F66]">
                  {saveMode === 'add_batch'
                    ? 'Saved as a private batch immediately. Public website availability updates only after your next weekly publish.'
                    : includeInNextPublish
                      ? 'Saved privately now and marked ready for your next weekly publish. Nothing appears on the public site yet.'
                      : 'Saved as a private draft. It stays hidden from the public website until you enable Show publicly and publish a weekly update.'}
                </p>
              </div>

              {/* Explicit final confirmation checkbox */}
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D4DFD9] bg-[#EEF4F1] p-3 text-xs text-[#143A2E]">
                <input
                  id="scan-final-confirm"
                  type="checkbox"
                  checked={finalConfirmed}
                  onChange={(e) => {
                    setFinalConfirmed(e.target.checked);
                    setSaveError(null);
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#143A2E] text-[#143A2E] focus:ring-[#0E6F56]"
                />
                <span>
                  <span className="font-semibold">I have compared all values against the medicine pack photos</span>{' '}
                  and confirm the name, strength, batch number, expiry date, MRP, and manually entered quantity are accurate.
                </span>
              </label>

              {saveError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
                >
                  {saveError}
                </div>
              )}

              {/* Footer buttons */}
              <div className="flex flex-col-reverse gap-2 border-t border-[#E2E0D6] pt-4 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  disabled={saving || scanning}
                  onClick={() => setStep('photos')}
                  className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-50"
                >
                  Back to photos
                </button>
                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={onClose}
                    className="rounded-lg border border-[#CBC8BC] bg-white px-4 py-2.5 text-xs font-medium text-[#43524A] hover:bg-[#F3F1EA] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      saving ||
                      scanning ||
                      unconfirmedConflicts.length > 0 ||
                      unconfirmedLowFields.length > 0 ||
                      unconfirmedDerivedDateFields.length > 0 ||
                      barcodeMismatchNeedsAck ||
                      !finalConfirmed ||
                      (requiresDuplicateReason && createNewReason.trim().length < 5) ||
                      liveDateCheck.errors.length > 0 ||
                      !liveMrpCheck.ok
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#143A2E] px-5 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#0E2B22] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {saving ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Saving…
                      </>
                    ) : unconfirmedConflicts.length > 0 ? (
                      `Resolve ${unconfirmedConflicts.length} conflict${unconfirmedConflicts.length === 1 ? '' : 's'} to save`
                    ) : unconfirmedLowFields.length > 0 ? (
                      `Confirm ${unconfirmedLowFields.length} field${unconfirmedLowFields.length === 1 ? '' : 's'} to save`
                    ) : unconfirmedDerivedDateFields.length > 0 ? (
                      `Confirm ${unconfirmedDerivedDateFields.length} derived date${unconfirmedDerivedDateFields.length === 1 ? '' : 's'} to save`
                    ) : barcodeMismatchNeedsAck ? (
                      'Verify or acknowledge barcode'
                    ) : !finalConfirmed ? (
                      'Tick confirmation to save'
                    ) : saveMode === 'add_batch' ? (
                      'Save batch (private draft)'
                    ) : (
                      'Save medicine & batch'
                    )}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
