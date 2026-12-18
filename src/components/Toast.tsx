import { useEffect, useState } from "react";
import "./Toast.css";

export type ToastType = "success" | "error" | "info";

export interface ToastMessage {
    id: number;
    type: ToastType;
    message: string;
}

interface ToastProps {
    messages: ToastMessage[];
    onDismiss: (id: number) => void;
}

export function Toast({ messages, onDismiss }: ToastProps) {
    return (
        <div className="toast-container">
            {messages.map((toast) => (
                <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
            ))}
        </div>
    );
}

function ToastItem({ toast, onDismiss }: { toast: ToastMessage; onDismiss: (id: number) => void }) {
    const [isExiting, setIsExiting] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => {
            setIsExiting(true);
            setTimeout(() => onDismiss(toast.id), 300);
        }, 3000);

        return () => clearTimeout(timer);
    }, [toast.id, onDismiss]);

    const handleClick = () => {
        setIsExiting(true);
        setTimeout(() => onDismiss(toast.id), 300);
    };

    return (
        <div
            className={`toast toast-${toast.type} ${isExiting ? 'toast-exit' : ''}`}
            onClick={handleClick}
        >
            <div className="toast-icon">
                {toast.type === "success" && "✓"}
                {toast.type === "error" && "✕"}
                {toast.type === "info" && "ℹ"}
            </div>
            <div className="toast-message">{toast.message}</div>
        </div>
    );
}

// Hook to manage toast messages
let toastId = 0;

export function useToast() {
    const [messages, setMessages] = useState<ToastMessage[]>([]);

    const showToast = (type: ToastType, message: string) => {
        const id = ++toastId;
        setMessages((prev) => [...prev, { id, type, message }]);
    };

    const dismissToast = (id: number) => {
        setMessages((prev) => prev.filter((m) => m.id !== id));
    };

    return {
        messages,
        showToast,
        dismissToast,
        success: (message: string) => showToast("success", message),
        error: (message: string) => showToast("error", message),
        info: (message: string) => showToast("info", message),
    };
}
