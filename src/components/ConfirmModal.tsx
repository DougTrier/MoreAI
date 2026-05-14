// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useTranslation } from '../i18n';
import './ConfirmModal.css';

interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmModal({
  isOpen,
  title,
  message,
  confirmText,
  cancelText,
  onConfirm,
  onCancel
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const resolvedConfirmText = confirmText ?? t('confirm.confirm', 'OK');
  const resolvedCancelText = cancelText ?? t('confirm.cancel', 'Cancel');
  if (!isOpen) return null;

  return (
    <div className="confirm-overlay" onClick={onCancel}>
      <div className="confirm-dialog" onClick={e => e.stopPropagation()}>
        <div className="confirm-title">{title}</div>
        <p className="confirm-message">{message}</p>
        <div className="confirm-actions">
          <button className="confirm-btn-cancel" onClick={onCancel}>{resolvedCancelText}</button>
          <button className="confirm-btn-destructive" onClick={onConfirm}>{resolvedConfirmText}</button>
        </div>
      </div>
    </div>
  );
}

