import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { connectivity, reportNetworkSuccess } from '../kiosk/connectivity';
import { deliveryQueue, type QueuedDelivery } from './uploadQueue';

/**
 * Keeps the delivery queue draining for as long as the kiosk is open: once on
 * mount (restoring anything a reload left behind), whenever the browser comes
 * back online, and on a slow timer. `onDelivered` fires for each record a
 * drain delivers, so the UI can swap in the QR code and remember the photo.
 */
export function useUploadQueueDrain(onDelivered?: (record: QueuedDelivery) => void): void {
  const callback = useRef(onDelivered);
  callback.current = onDelivered;

  useEffect(() => {
    let cancelled = false;
    const drain = async () => {
      // Fully offline: don't burn retry attempts (or backoff) on uploads
      // that cannot leave the tablet. The `online` event drains at once
      // when the network returns.
      if (connectivity() === 'offline') return;
      try {
        const { delivered } = await deliveryQueue.drain(api);
        if (delivered.length > 0) reportNetworkSuccess();
        if (!cancelled) delivered.forEach((record) => callback.current?.(record));
      } catch {
        // Storage unavailable: the next drain (or the result screen's poll) retries.
      }
    };
    void drain();
    const onOnline = () => void drain();
    window.addEventListener('online', onOnline);
    const timer = setInterval(() => void drain(), 15_000);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      clearInterval(timer);
    };
  }, []);
}

/** The live queue record for one delivery, polled so the result screen can react. */
export function useDeliveryStatus(id: string | null): QueuedDelivery | null {
  const [record, setRecord] = useState<QueuedDelivery | null>(null);

  useEffect(() => {
    if (!id) {
      setRecord(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      const found = await deliveryQueue.get(id).catch(() => null);
      if (!cancelled) setRecord(found);
    };
    void load();
    const timer = setInterval(() => void load(), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [id]);

  return record;
}
