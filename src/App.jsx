import { deleteMessageImmediately, isMessageHidden } from "./messageDeletion.js";
import { configureFastMessageRequests } from "./fastMessageRequests.js";
import { ensureChannelWatched, createChatConnectionRecovery } from "./chatConnection.js";
import { RoomPresenceProvider, useRoomPresenceMembers } from "./roomPresenceContext.js";
import { presenceSummary } from "./useRoomPresence.js";
import { createOutboxFlusher, createDraftSafeSubmit } from "./messageOutbox.js";
import { createRoomJoiner, callTransports, callFailureMessage, CALL_SIGNAL_ACK_TIMEOUT_MS } from "./callSignaling.js";
import { createIceConfigLoader, callVideoConstraints, applyCallBandwidthLimits } from "./callNetwork.js";
import { getChatViewportGeometry } from "./chatViewport.js";
import { chatReactions, getReactionEmoji, quickChatReactions } from "./chatReactions.js";
import FloatingReactions from "./FloatingReactions.jsx";
import { showLocalReaction } from "./reactionFeedback.js";
import { adminViewFromHash, adminViewTitles, navigateAdminView } from "./adminNavigation.js";
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import "./App.css";
import SayUpV2Hub from "./SayUpV2Hub";

import {
  Camera,
  CameraOff,
  Bookmark,
  Check,
  ChevronDown,
  CircleDot,
  Copy,
  Download,
  Headphones,
  Maximize2,
  Minimize2,
  Mic,
  MicOff,
  MoreHorizontal,
  Palette,
  Pin,
  Plus,
  Phone,
  PhoneOff,
  Reply,
  Search,
  Settings,
  Trash2,
  Users,
  Video,
  SwitchCamera,
} from "lucide-react";
import { io } from "socket.io-client";
const isMobile =
  typeof window !== "undefined" && window.innerWidth <= 768;

const apiKey = import.meta.env.VITE_STREAM_API_KEY;
const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:4000";
const loadCallIceConfig = createIceConfigLoader(`${API_BASE}/api/call/ice-servers`);

const ChatRuntimeContext = createContext(null);
let chatRuntimeRequest;

function loadChatRuntime() {
  chatRuntimeRequest ||= import("./streamRuntime.js").catch((error) => {
    chatRuntimeRequest = undefined;
    throw error;
  });
  return chatRuntimeRequest;
}

function getStreamClient(StreamChat) {
  return configureFastMessageRequests(StreamChat.getInstance(apiKey, {
    timeout: STREAM_REQUEST_TIMEOUT_MS,
    recoverStateOnReconnect: true,
    enableWSFallback: true,
    enableInsights: false,
  }));
}

async function connectStreamUserWithRetry(chatClient, user, token) {
  let lastError;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      if (chatClient.userID && chatClient.userID !== user.id) {
        await chatClient.disconnectUser().catch(() => {});
      }
      if (chatClient.userID === user.id) return;
      await chatClient.connectUser(user, token);
      return;
    } catch (error) {
      lastError = error;
      await wait(1000 * (attempt + 1));
    }
  }

  throw lastError || new Error("Could not connect on this slow network. Keep trying.");
}

const FullReactionPicker = lazy(() => import("./FullReactionPicker.jsx"));

function streamReactionOption(type, emoji, label) {
  return {
    type,
    name: label,
    Component: function ReactionEmoji() {
      return <span>{emoji}</span>;
    },
  };
}

const streamReactionOptions = chatReactions.map(({ type, emoji, label }) =>
  streamReactionOption(type, emoji, label)
);

const SAYUP_UI_THEMES = [
  { id: "champagne", label: "Champagne" },
  { id: "glass", label: "Emerald Glass" },
  { id: "midnight", label: "Midnight Jade" },
];

// Both files are part of the PWA precache, so the landing logo renders without
// a network request even when the app starts offline.
const SAYUP_LOGO_URL = "/pwa-192x192.png";
const SAYUP_LOGO_FALLBACK_URL = "/apple-touch-icon.png";
const DEFAULT_PAYMENT_SETTINGS = {
  upiId: "9781723138@sbi",
  upiName: "SayUp Subscription",
  currencyCode: "AED",
  currencyName: "UAE Dirham",
};

function readLocalJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function SayUpLogo({ alt = "" }) {
  const handleLogoError = (event) => {
    const image = event.currentTarget;

    if (!image.dataset.fallbackAttempted) {
      image.dataset.fallbackAttempted = "true";
      image.src = SAYUP_LOGO_FALLBACK_URL;
      return;
    }

    image.hidden = true;
    image.parentElement?.classList.add("sayup-logo-fallback");
  };

  return (
    <img
      src={SAYUP_LOGO_URL}
      alt={alt}
      aria-hidden={alt ? undefined : "true"}
      decoding="sync"
      onError={handleLogoError}
    />
  );
}

function SayUpThemePicker({ value, onChange }) {
  const selectedTheme = SAYUP_UI_THEMES.find((theme) => theme.id === value)
    || SAYUP_UI_THEMES[0];

  return (
    <label className="sayup-theme-picker" title="Change SayUp theme">
      <Palette size={17} aria-hidden="true" />
      <span className="sayup-theme-picker-label">{selectedTheme.label}</span>
      <ChevronDown className="sayup-theme-picker-chevron" size={16} aria-hidden="true" />
      <select
        aria-label="Choose SayUp theme"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {SAYUP_UI_THEMES.map((theme) => (
          <option key={theme.id} value={theme.id}>{theme.label}</option>
        ))}
      </select>
    </label>
  );
}

const quotedMessageSelector = (state) => ({
  quotedMessage: state.quotedMessage,
});

function WhatsAppQuotedMessagePreview() {
  const { useMessageComposer, useStateStore } = useContext(ChatRuntimeContext);
  const messageComposer = useMessageComposer();
  const { pendingDeleteIds } = useContext(ChatMessageActionsContext);
  const { quotedMessage } =
    useStateStore(messageComposer.state, quotedMessageSelector) || {};

  if (isMessageHidden(quotedMessage, pendingDeleteIds)) return null;

  const attachment = quotedMessage.attachments?.[0];
  const thumbnail =
    attachment?.thumb_url || attachment?.image_url ||
    (String(attachment?.mime_type || "").startsWith("image/")
      ? attachment?.asset_url
      : null);
  const previewText =
    quotedMessage.text ||
    (attachment?.type === "audio" || attachment?.type === "voiceRecording"
      ? "🎤 Voice message"
      : attachment?.type === "video"
        ? "▶ Video"
        : attachment
          ? "📎 Attachment"
          : "Message");

  return (
    <div className="sayup-composer-reply" aria-label="Replying to message">
      <span className="sayup-composer-reply-accent" aria-hidden="true" />
      <div className="sayup-composer-reply-copy">
        <strong>{quotedMessage.user?.name || "Member"}</strong>
        <span>{previewText}</span>
      </div>
      {thumbnail && (
        <img src={thumbnail} alt="Quoted attachment" draggable="false" />
      )}
      <button
        type="button"
        aria-label="Cancel reply"
        title="Cancel reply"
        onClick={() => messageComposer.setQuotedMessage(null)}
      >
        ×
      </button>
    </div>
  );
}

function SyncChatViewport({ channelId }) {
  useLayoutEffect(() => {
    if (!channelId) return undefined;

    const root = document.documentElement;
    const viewport = window.visualViewport;
    let viewportFrame = 0;

    const composerIsFocused = () => Boolean(
      document.activeElement?.closest?.(".private-room-message-composer"),
    );

    const writeViewport = () => {
      viewportFrame = 0;
      const focused = composerIsFocused();

      const { height: measuredHeight, top } = getChatViewportGeometry(
        viewport,
        window.innerHeight,
      );
      root.style.setProperty("--private-room-viewport-top", `${top}px`);
      if (measuredHeight !== null) {
        root.style.setProperty(
          "--private-room-visible-height",
          `${Math.round(measuredHeight * 100) / 100}px`,
        );
      }

      root.style.setProperty(
        "--private-room-composer-bottom",
        focused ? "0px" : "max(7px, env(safe-area-inset-bottom))",
      );
      root.classList.toggle("private-room-keyboard-open", focused);
    };

    const scheduleViewportWrite = () => {
      if (viewportFrame) return;
      viewportFrame = requestAnimationFrame(writeViewport);
    };

    const onViewportResize = () => {
      scheduleViewportWrite();
    };

    const onFocusIn = (event) => {
      if (!event.target?.closest?.(".private-room-message-composer")) return;
      scheduleViewportWrite();
    };

    const onFocusOut = () => {
      scheduleViewportWrite();
    };

    const restoreViewport = () => {
      if (document.visibilityState === "visible") scheduleViewportWrite();
    };

    // Safari can pan the visual viewport without resizing it when focusing
    // an input. Update the frame origin as well as its height, in the same RAF.
    viewport?.addEventListener("scroll", scheduleViewportWrite, { passive: true });
    viewport?.addEventListener("resize", onViewportResize, { passive: true });
    window.addEventListener("resize", onViewportResize, { passive: true });
    window.addEventListener("orientationchange", scheduleViewportWrite);
    window.addEventListener("pageshow", restoreViewport);
    document.addEventListener("visibilitychange", restoreViewport);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    writeViewport();

    return () => {
      cancelAnimationFrame(viewportFrame);
      viewport?.removeEventListener("scroll", scheduleViewportWrite);
      viewport?.removeEventListener("resize", onViewportResize);
      window.removeEventListener("resize", onViewportResize);
      window.removeEventListener("orientationchange", scheduleViewportWrite);
      window.removeEventListener("pageshow", restoreViewport);
      document.removeEventListener("visibilitychange", restoreViewport);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      root.style.removeProperty("--private-room-viewport-top");
      root.style.removeProperty("--private-room-visible-height");
      root.style.removeProperty("--private-room-composer-bottom");
      root.classList.remove("private-room-keyboard-open");
    };
  }, [channelId]);

  return null;
}

function HiddenBottomIndicator() {
  return null;
}

function LatestMessageList({ channelId }) {
  const { MessageList, useChannelStateContext } = useContext(ChatRuntimeContext);
  const listHostRef = useRef(null);
  const followFrameRef = useRef(0);
  const pinnedToLatestRef = useRef(true);
  const userIsScrollingRef = useRef(false);
  const lastUserScrollTopRef = useRef(0);
  const gestureViewportHeightRef = useRef(0);
  const resumeAtLatestRef = useRef(false);
  const interactionResetTimerRef = useRef(0);
  const [initialPositionReady, setInitialPositionReady] = useState(false);
  const [historyPaginationEnabled, setHistoryPaginationEnabled] = useState(false);
  const {
    channel,
    hasMore = false,
    hasMoreNewer = false,
    loading,
  } = useChannelStateContext("LatestMessageList");

  useLayoutEffect(() => {
    if (!channel?.initialized || loading || initialPositionReady) return undefined;

    // Position once when opening the room. Later incoming messages may follow
    // only when already at latest; keyboard and receipt updates never move it.
    let revealFrame = 0;
    let positionFrame = 0;
    let attempts = 0;
    const positionAtLatest = () => {
      const list = listHostRef.current?.querySelector(".str-chat__list");
      if (!list) {
        attempts += 1;
        if (attempts < 30) positionFrame = requestAnimationFrame(positionAtLatest);
        return;
      }
      list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
      revealFrame = requestAnimationFrame(() => {
        list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
        pinnedToLatestRef.current = true;
        setInitialPositionReady(true);
      });
    };
    positionFrame = requestAnimationFrame(positionAtLatest);

    return () => {
      cancelAnimationFrame(positionFrame);
      cancelAnimationFrame(revealFrame);
    };
  }, [channel, channelId, initialPositionReady, loading]);

  useLayoutEffect(() => {
    if (!initialPositionReady) return undefined;

    const list = listHostRef.current?.querySelector(".str-chat__list");
    if (!list) return undefined;

    const moveToLatest = () => {
      cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = requestAnimationFrame(() => {
        followFrameRef.current = requestAnimationFrame(() => {
          if (!pinnedToLatestRef.current || userIsScrollingRef.current) return;
          const latest = Math.max(0, list.scrollHeight - list.clientHeight);
          if (Math.abs(list.scrollTop - latest) > 1) list.scrollTop = latest;
        });
      });
    };

    const scrollAfterOwnSend = () => {
      // Sending is an explicit request to resume following.
      userIsScrollingRef.current = false;
      pinnedToLatestRef.current = true;
      moveToLatest();
    };


    const followIncomingAtLatest = () => {
      // Read the position before React inserts the incoming bubble. Never
      // infer intent from a later resize, which can make history look pinned.
      const gap = list.scrollHeight - list.clientHeight - list.scrollTop;
      if (!pinnedToLatestRef.current || userIsScrollingRef.current || Math.abs(gap) > 2) return;
      moveToLatest();
    };
    channel.on("message.new", followIncomingAtLatest);
    window.addEventListener("sayup:whatsapp-send-follow", scrollAfterOwnSend);

    return () => {
      cancelAnimationFrame(followFrameRef.current);
      window.clearTimeout(interactionResetTimerRef.current);
      window.removeEventListener("sayup:whatsapp-send-follow", scrollAfterOwnSend);
      channel.off("message.new", followIncomingAtLatest);
    };
  }, [channel, initialPositionReady]);

  const beginUserScroll = () => {
    window.clearTimeout(interactionResetTimerRef.current);
    userIsScrollingRef.current = true;
    const list = listHostRef.current?.querySelector(".str-chat__list");
    lastUserScrollTopRef.current = list?.scrollTop || 0;
    gestureViewportHeightRef.current = list?.clientHeight || 0;
    resumeAtLatestRef.current = Boolean(list && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 2);
    // Detach before Safari emits scroll/resize callbacks. Only an actual
    // downward scroll to the bottom (or a tap already there) can opt back in.
    pinnedToLatestRef.current = false;
    cancelAnimationFrame(followFrameRef.current);
    if (initialPositionReady && !historyPaginationEnabled) {
      setHistoryPaginationEnabled(true);
    }
  };

  const finishUserScroll = () => {
    window.clearTimeout(interactionResetTimerRef.current);
    interactionResetTimerRef.current = window.setTimeout(() => {
      userIsScrollingRef.current = false;
      const list = listHostRef.current?.querySelector(".str-chat__list");
      if (resumeAtLatestRef.current && list &&
          list.clientHeight === gestureViewportHeightRef.current &&
          Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 2) {
        pinnedToLatestRef.current = true;
      }
    }, 220);
  };

  const recordUserScrollPosition = (event) => {
    if (!userIsScrollingRef.current) return;
    const list = event.target?.closest?.(".str-chat__list") ||
      event.currentTarget.querySelector(".str-chat__list");
    if (!list) return;
    const distanceFromLatest =
      list.scrollHeight - list.clientHeight - list.scrollTop;
    if (list.clientHeight !== gestureViewportHeightRef.current || Math.abs(distanceFromLatest) > 2) {
      resumeAtLatestRef.current = false;
    } else if (list.scrollTop > lastUserScrollTopRef.current + 0.5) {
      resumeAtLatestRef.current = true;
    }
    lastUserScrollTopRef.current = list.scrollTop;
    finishUserScroll();
  };

  return (
    <div
      ref={listHostRef}
      className="sayup-latest-message-list"
      style={{ visibility: initialPositionReady ? "visible" : "hidden" }}
      aria-busy={!initialPositionReady}
      onTouchStartCapture={beginUserScroll}
      onTouchEndCapture={finishUserScroll}
      onPointerDownCapture={beginUserScroll}
      onPointerUpCapture={finishUserScroll}
      onScrollCapture={recordUserScrollPosition}
      onKeyDownCapture={(event) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
          beginUserScroll();
          finishUserScroll();
        }
      }}
      onWheelCapture={() => {
        beginUserScroll();
        finishUserScroll();
      }}
    >
      <MessageList
        hasMore={historyPaginationEnabled && hasMore}
        hasMoreNewer={historyPaginationEnabled && hasMoreNewer}
        returnAllReadData
        suppressAutoscroll
        hideDeletedMessages
        scrolledUpThreshold={48}
      />
    </div>
  );
}

const SAYUP_OUTBOX_PREFIX = "sayup_outbox_v1";

function KeepTypingSendButton({ sendMessage }) {
  const { SendButton: StreamSendButton, useMessageInputContext } = useContext(ChatRuntimeContext);
  const { textareaRef } = useMessageInputContext();
  const keepFocus = (event) => {
    const textarea = textareaRef.current;
    if (event.button === 0 && textarea && textarea.ownerDocument.activeElement === textarea) {
      // Let the click submit without moving focus off the iPhone keyboard.
      event.preventDefault();
    }
  };
  return <StreamSendButton sendMessage={sendMessage} onPointerDown={keepFocus} onMouseDown={keepFocus} />;
}

function ReliableMessageInput(props) {
  const { MessageInput, useMessageComposer, useChannelActionContext, useChannelStateContext } = useContext(ChatRuntimeContext);
  const messageComposer = useMessageComposer();
  const { updateMessage } = useChannelActionContext("ReliableMessageInput");
  const { channel } = useChannelStateContext("ReliableMessageInput");
  const queueKey = `${SAYUP_OUTBOX_PREFIX}:${channel?.getClient?.().userID || "guest"}:${channel?.cid || "room"}`;
  const updateMessageRef = useRef({ queueKey, updateMessage });
  useLayoutEffect(() => {
    updateMessageRef.current = { queueKey, updateMessage };
  }, [queueKey, updateMessage]);

  const delivery = useMemo(() => {
    const readQueue = () => {
      try {
        const value = JSON.parse(localStorage.getItem(queueKey) || "[]");
        return Array.isArray(value) ? value : [];
      } catch {
        return [];
      }
    };
    const writeQueue = (items) => {
      if (items.length) localStorage.setItem(queueKey, JSON.stringify(items));
      else localStorage.removeItem(queueKey);
    };
    const showMessage = (message) => {
      const action = updateMessageRef.current;
      // A send may finish after switching rooms; update only its own room UI.
      if (action.queueKey === queueKey) action.updateMessage?.(message);
    };
    // The factory stores showMessage; it never reads the ref during render.
    // eslint-disable-next-line react-hooks/refs
    const flush = createOutboxFlusher({
      readQueue, writeQueue, updateMessage: showMessage,
      sendMessage: (message, options) => channel.sendMessage(message, options),
      canSend: () => navigator.onLine,
    });
    const reportError = (error) => console.warn("Message remains queued", error);
    // This factory also stores callbacks without executing them during render.
    // eslint-disable-next-line react-hooks/refs
    const submitter = createDraftSafeSubmit({
      composer: messageComposer,
      enqueue({ localMessage, message, sendOptions }) {
        const queuedItem = {
          id: localMessage.id,
          localMessage: { ...localMessage, status: "sending", sayup_queued: true },
          message: { ...message, id: message.id || localMessage.id },
          sendOptions,
          queuedAt: new Date().toISOString(),
        };
        writeQueue([...readQueue().filter((item) => item.id !== queuedItem.id), queuedItem]);
      },
      flush,
      onQueued({ localMessage }) {
        showMessage({ ...localMessage, status: "sending", sayup_queued: true });
        window.dispatchEvent(new Event("sayup:whatsapp-send-follow"));
      },
      onError: reportError,
    });
    const restoreQueuedMessages = () => {
      for (const item of readQueue()) {
        showMessage({
          ...item.localMessage,
          created_at: item.localMessage?.created_at ? new Date(item.localMessage.created_at) : new Date(),
          status: "sending", sayup_queued: true,
        });
      }
    };
    return { restoreQueuedMessages, submit: submitter.submit,
      start: () => { void flush.start().catch(reportError); },
      pause: flush.pause,
      acknowledge: flush.acknowledge,
      dispose: () => { flush.dispose(); submitter.dispose(); },
      flush: () => { void flush().catch(reportError); } };
  }, [channel, messageComposer, queueKey]);

  useEffect(() => {
    if (!channel) return undefined;
    delivery.start();
    delivery.restoreQueuedMessages();
    const messageSubscription = channel.on("message.new", event => {
      delivery.acknowledge(event.message);
    });
    const connectionSubscription = channel.getClient().on("connection.changed", (event) => {
      if (event.online) delivery.flush();
    });
    const onVisibility = () => {
      if (!document.hidden) delivery.start();
    };
    const onOnline = () => delivery.start();
    window.addEventListener("online", onOnline);
    window.addEventListener("pageshow", onOnline);
    window.addEventListener("offline", delivery.pause);
    document.addEventListener("visibilitychange", onVisibility);
    if (navigator.onLine) delivery.flush();
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pageshow", onOnline);
      window.removeEventListener("offline", delivery.pause);
      document.removeEventListener("visibilitychange", onVisibility);
      connectionSubscription.unsubscribe();
      messageSubscription.unsubscribe();
      delivery.dispose();
    };
  }, [channel, delivery]);

  return <MessageInput {...props} overrideSubmitHandler={delivery.submit} />;
}

function ChatConnectionRecovery({ client, channel }) {
  useEffect(() => {
    const recovery = createChatConnectionRecovery({ client, channel,
      canRecover: () => navigator.onLine && !document.hidden,
    });
    const resume = () => { void recovery.resume(); };
    const visibility = () => { if (document.hidden) recovery.pause(); else resume(); };
    const changed = client.on("connection.changed", event => { if (event.online) resume(); });
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", visibility);
    resume();
    return () => {
      recovery.dispose();
      changed.unsubscribe();
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [client, channel]);
  return null;
}

function RoomReadReceiptCoordinator({ channel, clientUserId, children }) {
  useEffect(() => {
    if (!channel) return undefined;

    let pendingReadFrame = 0;
    const messageListIsAtLatest = () => {
      const messageList = document.querySelector(
        ".private-room-message-area .str-chat__list",
      );
      if (!messageList) return false;

      const distanceFromLatest =
        messageList.scrollHeight -
        messageList.clientHeight -
        messageList.scrollTop;
      return distanceFromLatest <= 48;
    };

    const markRoomRead = (openingRoom = false) => {
      if (document.hidden || (!openingRoom && !messageListIsAtLatest())) return;
      channel.markRead().catch(() => {
        // A temporary connection loss must not interrupt the room UI. Stream
        // retries receipt state after reconnection or the next visible message.
      });
    };

    const handleNewMessage = (event) => {
      if (event.message?.user?.id === clientUserId) return;
      cancelAnimationFrame(pendingReadFrame);
      pendingReadFrame = requestAnimationFrame(() => markRoomRead(false));
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) markRoomRead(false);
    };

    const messageSubscription = channel.on("message.new", handleNewMessage);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleVisibilityChange);

    // Opening rooms always shows the newest message, so mark that visible
    // message read without adding any scrolling behavior here.
    markRoomRead(true);

    return () => {
      cancelAnimationFrame(pendingReadFrame);
      messageSubscription.unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleVisibilityChange);
    };
  }, [channel, clientUserId]);

  return <>{children}</>;
}

function normaliseIdentifier(value, fallback = "item") {
  const cleaned = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

  return cleaned || fallback;
}

function createPrivateRoomId(accessKey, roomCode) {
  return `key_${normaliseIdentifier(accessKey, "unknown")}_room_${normaliseIdentifier(roomCode, "room")}`;
}

function createStreamUserId(accessKey, displayName, deviceId) {
  // Identity is per device so two people can share the same display name
  // in one room. Username is only a label on the Stream user profile.
  void displayName;
  return `key_${normaliseIdentifier(accessKey, "unknown")}_user_${normaliseIdentifier(deviceId, "device")}`;
}

function getChannelMemberIds(members) {
  if (!members) return [];
  const values = Array.isArray(members) ? members : Object.values(members);
  const ids = values
    .map((member) => {
      if (!member) return "";
      if (typeof member === "string") return member;
      return member.user_id || member.userId || member.user?.id || member.id || "";
    })
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  if (!ids.length && members && !Array.isArray(members)) {
    return Object.keys(members).filter((key) => !/^\d+$/.test(key));
  }
  return [...new Set(ids)];
}

const DEFAULT_API_TIMEOUT_MS = 45000;
const ROOM_OPEN_WAIT_MS = 18000;
const STREAM_REQUEST_TIMEOUT_MS = 20000;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function apiFetch(url, options = {}, config = {}) {
  const { retries = 4, timeoutMs = DEFAULT_API_TIMEOUT_MS } = config;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok && response.status >= 500 && attempt < retries) {
        await wait(900 * (attempt + 1));
        continue;
      }

      return response;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;

      if (attempt < retries) {
        await wait(900 * (attempt + 1));
        continue;
      }
    }
  }

  if (lastError?.name === "AbortError") {
    throw new Error("Still connecting on a slow network. Keep the app open — it will retry.");
  }

  throw lastError || new Error("Network request failed. Please check your internet connection.");
}

function getDeviceId() {
  let deviceId = localStorage.getItem("device_id");

  if (!deviceId) {
    deviceId = `device_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem("device_id", deviceId);
  }

  return deviceId;
}

function getClientDeviceInfo() {
  const userAgent = navigator.userAgent || "";
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const isTouchMac = /Mac/.test(platform) && navigator.maxTouchPoints > 1;

  if (/iPad/.test(userAgent) || isTouchMac) {
    return { deviceName: "Apple iPad", deviceType: "iOS", platform: "iPadOS" };
  }
  if (/iPhone/.test(userAgent)) {
    return { deviceName: "Apple iPhone", deviceType: "iOS", platform: "iOS" };
  }
  if (/Android/.test(userAgent)) {
    const model = userAgent.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|;|\))/i)?.[1]?.trim();
    const usefulModel = model && !/^[a-z]$/i.test(model) ? model : "Android device";
    return { deviceName: usefulModel, deviceType: "Android", platform: "Android" };
  }
  if (/Windows/.test(userAgent) || /Win/.test(platform)) {
    return { deviceName: "Windows PC", deviceType: "Windows", platform: "Windows" };
  }
  if (/Macintosh|Mac OS/.test(userAgent) || /Mac/.test(platform)) {
    return { deviceName: "Apple Mac", deviceType: "Mac", platform: "macOS" };
  }
  if (/Linux/.test(userAgent) || /Linux/.test(platform)) {
    return { deviceName: "Linux device", deviceType: "Linux", platform: "Linux" };
  }

  return { deviceName: "Other device", deviceType: "Other", platform };
}

function getFallbackLocationInfo() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";

  return {
    country: "Unknown",
    countryCode: "",
    timezone,
  };
}

let clientContextPromise;
let clientContextFetchedAt = 0;

async function getClientLocationInfo(maxAgeMs = Infinity) {
  if (!clientContextPromise || Date.now() - clientContextFetchedAt >= maxAgeMs) {
    clientContextFetchedAt = Date.now();
    clientContextPromise = apiFetch("/api/client-context", { cache: "no-store" }, { retries: 0, timeoutMs: 750 })
      .then(async (response) => {
        if (!response.ok) throw new Error("Location lookup failed");
        const data = await response.json();
        const reportedCode = String(data.countryCode || "").toUpperCase();
        const countryCode = /^[A-Z]{2}$/.test(reportedCode) && reportedCode !== "ZZ" ? reportedCode : "";
        const regionNames = typeof Intl.DisplayNames === "function"
          ? new Intl.DisplayNames(["en"], { type: "region" })
          : null;
        const country = countryCode && regionNames
          ? regionNames.of(countryCode)
          : "Unknown";

        return {
          country: country || "Unknown",
          countryCode,
          timezone: data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "",
        };
      })
      .catch(() => {
        clientContextPromise = undefined;
        return getFallbackLocationInfo();
      });
  }

  return clientContextPromise;
}


const publicStunServers = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];
const fallbackTurnServers = [
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
      "turns:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];
let turnServers = [];
try {
  const raw = import.meta.env.VITE_TURN_SERVERS;
  if (raw && raw.trim().length) {
    turnServers = JSON.parse(raw);
  }
} catch (err) {
  console.warn("failed to parse VITE_TURN_SERVERS", err);
  turnServers = [];
}

const defaultIceServers = [
  ...turnServers,
  ...publicStunServers,
  ...fallbackTurnServers,
];

function normalizeIceServers(value) {
  if (!Array.isArray(value)) return [];

  return value.filter((server) => {
    if (!server || typeof server !== "object") return false;
    if (typeof server.urls === "string") return Boolean(server.urls.trim());
    return Array.isArray(server.urls) && server.urls.some(Boolean);
  });
}

function mergeIceServers(...groups) {
  const seen = new Set();

  return groups.flatMap(normalizeIceServers).filter((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    const key = `${urls.join("|")}::${server.username || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function formatTime(dateValue) {
  if (!dateValue) return "";
  const date = new Date(dateValue);
  return date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function roundActionButton(background) {
  return {
    width: 58,
    height: 58,
    borderRadius: 999,
    border: "none",
    background,
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 8px 30px rgba(0,0,0,0.22)",
  };
}

function CallHeader({
  room,
  callsEnabled,
  onStartAudio,
  onStartVideo,
  inCall,
  callType,
  joinedRoom,
  onExitRoom,
  onOpenSupport,
  onClearChat,
  clearingChat,
  onOpenV2,
}) {
  const { TypingIndicator: StreamTypingIndicator, useChatContext } = useContext(ChatRuntimeContext);
  const roomPresence = useRoomPresenceMembers();
  const { client: chatClient } = useChatContext();
  const otherMembers = roomPresence.filter(member => member.userId !== chatClient?.userID);
  const onlineMembers = otherMembers.filter(member => member.isOnline);
  const presenceOnline = onlineMembers.length > 0;
  const presenceLabel = presenceOnline
    ? `${onlineMembers.map(member => member.name).join(", ")} · Online`
    : otherMembers.length
      ? `${otherMembers[0].name} · ${presenceSummary(otherMembers[0])}`
      : "Status unknown";
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const compact = typeof window !== "undefined" && window.innerWidth <= 768;
  const roomInitial = String(room || "R").trim().slice(0, 1).toUpperCase();

  const actions = [
    {
      label: "Call",
      title: callsEnabled ? "Start audio call" : "Calls disabled for this room",
      onClick: onStartAudio,
      disabled: !callsEnabled || !joinedRoom || inCall,
      background: "rgba(255,255,255,0.18)",
      icon: <Phone size={compact ? 17 : 21} color="#fff" />,
    },
    {
      label: "Video",
      title: callsEnabled ? "Start video call" : "Calls disabled for this room",
      onClick: onStartVideo,
      disabled: !callsEnabled || !joinedRoom || inCall,
      background: "rgba(255,255,255,0.22)",
      icon: <Video size={compact ? 17 : 21} color="#fff" />,
    },
    {
      label: "Clear",
      title: "Clear chat for everyone",
      onClick: onClearChat,
      disabled: !joinedRoom || clearingChat,
      background: "rgba(181,138,72,0.14)",
      icon: <Trash2 size={compact ? 17 : 21} color="#fff" />,
    },
    {
      label: "Exit",
      title: "Exit room",
      onClick: onExitRoom,
      disabled: false,
      background: "linear-gradient(180deg, #ff5a5f 0%, #e9272f 100%)",
      icon: <PhoneOff size={compact ? 17 : 21} color="#fff" />,
    },
  ];

  const menuActions = [
    {
      label: "Audio call",
      icon: <Phone size={18} />,
      onClick: onStartAudio,
      disabled: !callsEnabled || !joinedRoom || inCall,
    },
    {
      label: "Video call",
      icon: <Video size={18} />,
      onClick: onStartVideo,
      disabled: !callsEnabled || !joinedRoom || inCall,
    },
    { label: "Search messages", icon: <Search size={18} />, onClick: () => onOpenV2("search") },
    { label: "Saved messages", icon: <Bookmark size={18} />, onClick: () => onOpenV2("saved") },
    { label: "Media and files", icon: <Camera size={18} />, onClick: () => onOpenV2("media") },
    { label: "Room members", icon: <Users size={18} />, onClick: () => onOpenV2("members") },
    { label: "Appearance and settings", icon: <Settings size={18} />, onClick: () => onOpenV2("settings") },
  ];

  useEffect(() => {
    if (!menuOpen) return undefined;

    const closeOnOutsidePress = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setMenuOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menuOpen]);

  const runMenuAction = (action) => {
    setMenuOpen(false);
    action();
  };

  return (
    <header
      className="private-room-call-header"
      style={{
        minHeight: compact ? 76 : 92,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: compact ? 6 : 16,
        padding: compact ? "8px 8px" : "12px 20px",
        background:
          "linear-gradient(110deg, #075e54 0%, #087f70 56%, #0797a8 100%)",
        color: "#fff",
        borderBottom: "1px solid rgba(255,255,255,0.20)",
        width: "100%",
        flexShrink: 0,
        zIndex: 220,
        position: "relative",
        boxSizing: "border-box",
        boxShadow: "0 8px 24px rgba(15,118,110,0.18)",
        overflow: "visible",
      }}
    >
      <div
        className="private-room-header-user"
        style={{
          display: "flex",
          alignItems: "center",
          minWidth: 0,
          flex: "1 1 auto",
          gap: compact ? 7 : 13,
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          onClick={onExitRoom}
          aria-label="Back to login"
          title="Back to login"
          style={{
            width: compact ? 34 : 42,
            height: compact ? 40 : 46,
            border: "none",
            borderRadius: 999,
            background: "rgba(255,255,255,0.10)",
            color: "#fff",
            fontSize: compact ? 27 : 32,
            lineHeight: 1,
            cursor: "pointer",
            padding: 0,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          ‹
        </button>

        <div
            className="private-room-header-avatar"
            style={{
              position: "relative",
              width: compact ? 42 : 58,
              height: compact ? 42 : 58,
              borderRadius: "50%",
              background: "rgba(255,255,255,0.96)",
              color: "#0f766e",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: compact ? 18 : 25,
              fontWeight: 950,
              boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
              flexShrink: 0,
            }}
          >
            {roomInitial}
            <span
              style={{
                position: "absolute",
                right: -1,
                bottom: 1,
                width: compact ? 9 : 12,
                height: compact ? 9 : 12,
                borderRadius: "50%",
                background: presenceOnline ? "#4ade80" : "#cbd5e1",
                border: "2px solid #fff",
              }}
            />
        </div>

        <div style={{ minWidth: 0, overflow: "hidden" }}>
          <div
            style={{
              fontWeight: 950,
              fontSize: compact ? 15 : 22,
              lineHeight: 1.1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            Room {room}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              fontSize: compact ? 10 : 13,
              opacity: 0.96,
              marginTop: 4,
              whiteSpace: "nowrap",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: presenceOnline ? "#4ade80" : "#cbd5e1",
                flexShrink: 0,
              }}
            />
            <div className="sayup-header-presence" aria-live="polite" aria-atomic="true">
              <span className="sayup-header-connection">
                {inCall
                  ? callType === "video"
                    ? "Video call active"
                    : "Audio call active"
                  : !callsEnabled
                    ? "Calls disabled"
                    : joinedRoom ? presenceLabel : "Connecting..."}
              </span>
              {!inCall && <StreamTypingIndicator />}
            </div>
          </div>
        </div>
      </div>

      <div className="private-room-header-utilities" ref={menuRef}>
        <button
          type="button"
          className="private-room-support-button"
          onClick={onOpenSupport}
          title="Open room support"
          aria-label="Open room support"
        >
          <Headphones size={15} aria-hidden="true" />
          <span>Support</span>
        </button>

        <button
          type="button"
          className={`sayup-v2-open-button${menuOpen ? " is-open" : ""}`}
          onClick={() => setMenuOpen((current) => !current)}
          title="More room options"
          aria-label="More room options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <MoreHorizontal size={21} aria-hidden="true" />
        </button>

        {menuOpen && (
          <div className="private-room-more-menu" role="menu" aria-label="Room options">
            <div className="private-room-more-menu-heading">
              <span>Room {room}</span>
              <strong>More options</strong>
            </div>
            <div className="private-room-more-menu-list">
              {menuActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  role="menuitem"
                  disabled={action.disabled}
                  onClick={() => runMenuAction(action.onClick)}
                >
                  <span>{action.icon}</span>
                  {action.label}
                </button>
              ))}
              <div className="private-room-more-menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="is-warning"
                disabled={!joinedRoom || clearingChat}
                onClick={() => runMenuAction(onClearChat)}
              >
                <span><Trash2 size={18} /></span>
                {clearingChat ? "Clearing chat…" : "Clear chat for everyone"}
              </button>
              <button
                type="button"
                role="menuitem"
                className="is-destructive"
                onClick={() => runMenuAction(onExitRoom)}
              >
                <span><PhoneOff size={18} /></span>
                Exit room
              </button>
            </div>
          </div>
        )}
      </div>

      <div
        className="private-room-header-actions"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: compact ? 4 : 12,
          flex: "0 0 auto",
          minWidth: 0,
        }}
      >
        {actions.map((action) => (
          <div
            key={action.label}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 2,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              className={`private-room-header-action private-room-header-action-${action.label.toLowerCase()}`}
              onClick={action.onClick}
              title={action.title}
              aria-label={action.title}
              disabled={action.disabled}
              style={{
                width: compact ? 38 : 52,
                height: compact ? 38 : 52,
                borderRadius: 999,
                border: "1px solid rgba(255,255,255,0.28)",
                background: action.background,
                cursor: action.disabled ? "not-allowed" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                boxShadow:
                  action.label === "Exit"
                    ? "0 7px 18px rgba(185,28,28,0.34)"
                    : "0 7px 18px rgba(0,0,0,0.15)",
                opacity: action.disabled ? 0.48 : 1,
                padding: 0,
              }}
            >
              {action.icon}
            </button>
            <span
              style={{
                display: "block",
                fontSize: compact ? 9 : 12,
                lineHeight: 1,
                color: "#fff",
                fontWeight: 900,
                textShadow: "0 1px 2px rgba(0,0,0,0.20)",
              }}
            >
              {action.label}
            </span>
          </div>
        ))}
      </div>
    </header>
  );
}

function CallOverlay({
  visible,
  minimized,
  onToggleMinimized,
  inCall,
  incoming,
  callType,
  remoteName,
  connectionMessage,
  localVideoRef,
  remoteVideoRef,
  remoteAudioRef,
  onAnswer,
  answering,
  onDecline,
  onHangup,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onShareScreen,
  onOpenSupport,
  muted,
  cameraOff,
  remoteStream,
  facingMode,
  audioPlaybackBlocked = false,
  onResumeAudio,
}) {
  if (!visible) return null;

  const isVideo = (incoming?.callType || callType) === "video";
  const isMini = isVideo && minimized;
  const isRinging = Boolean(incoming && !inCall && !answering);
  const statusText = answering ? "Connecting…" : incoming
    ? incoming.callType === "video"
      ? "Incoming video call"
      : "Incoming audio call"
    : remoteStream
      ? isVideo
        ? "Video call connected"
        : "Audio call connected"
      : connectionMessage || "Calling...";

  return (
    <div
      className={`video-call-overlay ${isVideo ? "is-video" : "is-audio"}${isMini ? " is-minimized" : ""}${isRinging ? " is-ringing" : ""}`}
    >
      <audio ref={remoteAudioRef} autoPlay playsInline className="video-call-remote-audio" />

      <div className="video-call-topbar">
        <div className="video-call-contact">
          <div className="video-call-contact-name">{remoteName || "Contact"}</div>
          <div className="video-call-status">
            <span className="video-call-status-dot" />
            {statusText}
          </div>
        </div>

        <div className="video-call-top-actions">
          {isVideo && (
            <button
              type="button"
              className="video-call-size-button"
              onClick={onToggleMinimized}
              aria-label={isMini ? "Restore full video call" : "Minimize video call and open chat"}
            >
              <span>
                {isMini ? <Maximize2 size={16} aria-hidden="true" /> : <Minimize2 size={16} aria-hidden="true" />}
                {isMini ? "Expand" : "Minimize"}
              </span>
            </button>
          )}
          {onOpenSupport && (
            <button type="button" className="video-call-support-button" onClick={onOpenSupport}>
              Support
            </button>
          )}
        </div>
      </div>

      {connectionMessage && (
        <div className="video-call-connection-message">{connectionMessage}</div>
      )}

      {audioPlaybackBlocked && onResumeAudio && (
        <button
          type="button"
          className="video-call-audio-unlock"
          onClick={onResumeAudio}
        >
          <Mic size={17} aria-hidden="true" />
          Tap to hear the call
        </button>
      )}

      <div className="video-call-stage">
        {isVideo ? (
          <>
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="video-call-remote-video"
            />

            {!remoteStream && (
              <div className="video-call-waiting">{isRinging ? "Incoming video" : "Connecting video…"}</div>
            )}

            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className={`video-call-local-video ${cameraOff ? "is-hidden" : ""}`}
            />
          </>
        ) : (
          <div className="video-call-audio-stage">
            <div className="video-call-avatar">
              {(remoteName || "C").slice(0, 1).toUpperCase()}
            </div>
            <div>{remoteStream ? "Connected" : "Connecting…"}</div>
          </div>
        )}
      </div>

      {incoming && !inCall ? (
        <div className="video-call-incoming-actions">
          <button
            type="button"
            onClick={onDecline}
            className="video-call-action is-danger"
            title="Decline"
            aria-label="Decline call"
          >
            <PhoneOff size={24} color="#fff" />
            <span>Decline</span>
          </button>
          <button
            type="button"
            onClick={onAnswer}
            disabled={answering}
            className="video-call-action is-answer"
            title="Answer"
            aria-label="Answer call"
          >
            <Phone size={24} color="#fff" />
            <span>{answering ? "Connecting…" : "Answer"}</span>
          </button>
        </div>
      ) : (
        <div className="video-call-controls" role="toolbar" aria-label="Call controls">
          {isVideo && (
            <button
              type="button"
              onClick={onSwitchCamera}
              className="video-call-action"
              title={facingMode === "environment" ? "Switch to front camera" : "Switch to back camera"}
              aria-label={facingMode === "environment" ? "Switch to front camera" : "Switch to back camera"}
              disabled={cameraOff}
            >
              <SwitchCamera size={23} color="#fff" />
              <span>Switch</span>
            </button>
          )}

          {isVideo && (
            <button
              type="button"
              onClick={onToggleCamera}
              className={`video-call-action ${cameraOff ? "is-off" : ""}`}
              title={cameraOff ? "Turn camera on" : "Turn camera off"}
              aria-label={cameraOff ? "Turn camera on" : "Turn camera off"}
            >
              {cameraOff ? <CameraOff size={23} color="#fff" /> : <Camera size={23} color="#fff" />}
              <span>Camera</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleMute}
            className={`video-call-action ${muted ? "is-off" : ""}`}
            title={muted ? "Unmute" : "Mute"}
            aria-label={muted ? "Unmute microphone" : "Mute microphone"}
          >
            {muted ? <MicOff size={23} color="#fff" /> : <Mic size={23} color="#fff" />}
            <span>{muted ? "Unmute" : "Mute"}</span>
          </button>

          <button
            type="button"
            onClick={onHangup}
            className="video-call-action is-danger"
            title="End call"
            aria-label="End call"
          >
            <PhoneOff size={25} color="#fff" />
            <span>End</span>
          </button>
        </div>
      )}
    </div>
  );
}

function SupportModal({
  open,
  mode,
  form,
  onChange,
  onClose,
  onSubmit,
  sending,
  tickets = [],
  loading = false,
  replyText = "",
  setReplyText = () => {},
  onReply = () => {},
}) {
  if (!open) return null;

  const isRoom = mode === "room";

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2500,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 18,
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 430,
          background: "#ffffff",
          borderRadius: 24,
          padding: 20,
          boxShadow: "0 24px 70px rgba(0,0,0,0.32)",
          boxSizing: "border-box",
        }}
      >
        <h2
          style={{
            margin: "0 0 6px",
            color: "#17343a",
            fontSize: 22,
            fontWeight: 800,
          }}
        >
          {isRoom ? "Room Support" : "Contact Support"}
        </h2>

        <p style={{ margin: "0 0 16px", color: "#64748b", fontSize: 14 }}>
          {isRoom
            ? "Tell us what is wrong in this room."
            : "Send a message before login or for subscription help."}
        </p>

        {!isRoom && (
          <>
            <input
              value={form.name}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder="Your name"
              style={supportInputStyle}
            />

            <input
              value={form.contact}
              onChange={(e) => onChange({ contact: e.target.value })}
              placeholder="Phone or email"
              style={supportInputStyle}
            />

            <input
              value={form.accessKey}
              onChange={(e) => onChange({ accessKey: e.target.value })}
              placeholder="Access Key, optional"
              style={supportInputStyle}
            />
          </>
        )}

        <select
  value={form.issueType}
  onChange={(e) => onChange({ issueType: e.target.value })}
  style={{
    width: "100%",
    marginTop: 10,
    padding: 12,
    borderRadius: 999,
    border: "1px solid #d1d5db",
    background: "#f8fafc",
    boxSizing: "border-box",
  }}

        >
          {isRoom ? (
            <>
              <option>Room issue</option>
              <option>Technical issue</option>
              <option>Device issue</option>
              <option>Access Key issue</option>
              <option>Other</option>
            </>
          ) : (
            <>
              <option>I want to buy a subscription</option>
              <option>Payment issue</option>
              <option>Access Key not received</option>
              <option>Login problem</option>
              <option>Subscription renewal</option>
              <option>Device reset request</option>
              <option>Other</option>
            </>
          )}
        </select>
{tickets.length > 0 && (
  <div
    style={{
      marginTop: 12,
      marginBottom: 12,
      padding: 12,
      borderRadius: 14,
      background: "#f8fafc",
      border: "1px solid #e2e8f0",
      maxHeight: 260,
      overflowY: "auto",
    }}
  >
    <div style={{ fontWeight: 900, marginBottom: 10 }}>
      Support Conversation
    </div>

    {tickets
  .filter(
    (ticket) =>
      ticket.status !== "closed" &&
      ticket.status !== "solved" &&
      ticket.status !== "archived"
  )
  .map((ticket) => (
      <div
        key={ticket.id}
        style={{
          marginBottom: 14,
          paddingBottom: 12,
          borderBottom: "1px solid #e2e8f0",
        }}
      >
        <div style={{ fontSize: 12, color: "#64748b", marginBottom: 8 }}>
          Ticket: {ticket.status} · {ticket.issueType || "Support"}
        </div>

        {(ticket.messages || []).map((msg) => (
          <div
            key={msg.id}
            style={{
              marginBottom: 8,
              padding: 10,
              borderRadius: 12,
              background: msg.senderType === "admin" ? "#ecfdf5" : "#eef2ff",
              color: "#0f172a",
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 900, marginBottom: 4 }}>
              {msg.senderType === "admin" ? "Admin" : "You"}
            </div>

            <div style={{ fontSize: 13 }}>{msg.message}</div>

            <div style={{ fontSize: 10, color: "#64748b", marginTop: 5 }}>
              {msg.createdAt ? new Date(msg.createdAt).toLocaleString() : ""}
            </div>
          </div>
        ))}

        <textarea
          value={replyText}
          onChange={(e) => setReplyText(e.target.value)}
          placeholder="Reply to admin..."
          rows={2}
          style={{
            width: "100%",
            marginTop: 8,
            padding: 10,
            borderRadius: 10,
            border: "1px solid #cbd5e1",
            boxSizing: "border-box",
          }}
        />

        <button
          type="button"
          onClick={() => onReply(ticket.id)}
          disabled={sending}
          style={{
            marginTop: 8,
            width: "100%",
            padding: 10,
            borderRadius: 999,
            border: "none",
            background: "#0f766e",
            color: "#fff",
            fontWeight: 800,
            cursor: "pointer",
          }}
        >
          Reply to Support
        </button>
      </div>
    ))}
  </div>
)}
        <textarea
          value={form.message}
          onChange={(e) => onChange({ message: e.target.value })}
          placeholder="Write your message"
          rows={5}
          style={{
            ...supportInputStyle,
            height: "auto",
            borderRadius: 16,
            resize: "vertical",
            paddingTop: 12,
          }}
        />

        <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
          <button
            onClick={onClose}
            disabled={sending}
            style={{
              flex: 1,
              height: 46,
              borderRadius: 999,
              border: "1px solid #cbd5e1",
              background: "#fff",
              color: "#334155",
              fontWeight: 800,
              cursor: sending ? "not-allowed" : "pointer",
            }}
          >
            Cancel
          </button>

          <button
            onClick={onSubmit}
            disabled={sending}
            style={{
              flex: 1,
              height: 46,
              borderRadius: 999,
              border: "none",
              background: "linear-gradient(180deg, #34d399 0%, #059669 100%)",
              color: "#fff",
              fontWeight: 800,
              cursor: sending ? "not-allowed" : "pointer",
            }}
          >
            {sending ? "Sending..." : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}

const supportInputStyle = {
  width: "100%",
  height: 46,
  borderRadius: 999,
  border: "1px solid #dbe3ea",
  background: "#f8fafc",
  padding: "0 14px",
  fontSize: 14,
  outline: "none",
  color: "#0f172a",
  boxSizing: "border-box",
  marginBottom: 10,
};

const adminInputStyle = {
  width: "100%",
  minHeight: 44,
  borderRadius: 12,
  border: "1px solid #d1d5db",
  background: "#fff",
  padding: "10px 12px",
  fontSize: 14,
  outline: "none",
  color: "#0f172a",
  boxSizing: "border-box",
  marginBottom: 10,
};

const adminButtonStyle = {
  width: "100%",
  minHeight: 44,
  borderRadius: 12,
  border: "none",
  color: "#fff",
  fontWeight: 800,
  cursor: "pointer",
  padding: "10px 12px",
};

const adminCardStyle = {
  border: "1px solid #e5e7eb",
  borderRadius: 18,
  padding: 18,
  background: "#f8fafc",
  boxSizing: "border-box",
};

function WebRTCCall({
  roomId,
  displayRoomId,
  myName,
  onExitRoom,
  onOpenSupport,
  onFullscreenChange,
  onClearChat,
  clearingChat,
  onOpenV2,
}) {
  const socketRef = useRef(null);
  const roomJoinerRef = useRef(null);
  const callAttemptRef = useRef(0);
  const offerPreparationRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const pendingOfferRef = useRef(null);
  const iceQueueRef = useRef([]);
  const localIceCandidatesRef = useRef([]);
  const acceptedRef = useRef(false);
  const answeringRef = useRef(false);
  const incomingRoutesRef = useRef(null);
  const answerPreparedPeerRef = useRef(null);
  const isCallerRef = useRef(false);
  const offerPreparedRef = useRef(false);
  const disconnectTimeoutRef = useRef(null);
  const callActiveRef = useRef(false);
  const userMutedRef = useRef(false);
  const audioRepairInFlightRef = useRef(false);
  const audioWatchdogRef = useRef(null);
  const lastAudioBytesSentRef = useRef(null);
  const stagnantAudioChecksRef = useRef(0);
  const lastAudioRepairAtRef = useRef(0);
  const iceServersRef = useRef(defaultIceServers);
  const iceRestartInFlightRef = useRef(false);
  const lastIceRestartAtRef = useRef(0);
  const relayCandidateSeenRef = useRef(false);
  const activeCallTypeRef = useRef(null);
  const connectionAttemptTimeoutRef = useRef(null);
  const fastRecoveryUsedRef = useRef(false);
  const callSetupTimerRef = useRef(null);
  const audioContextRef = useRef(null);
  const audioUnlockedRef = useRef(false);

  // Call controls become ready only after actual signaling membership is
  // confirmed; chat availability alone does not mean the call route is ready.
  const [joinedRoom, setJoinedRoom] = useState(false);
  const [callsEnabled, setCallsEnabled] = useState(true);
  const [remoteStream, setRemoteStream] = useState(null);
  const [incoming, setIncoming] = useState(null);
  const [answering, setAnswering] = useState(false);
  const [inCall, setInCall] = useState(false);
  const [callMinimized, setCallMinimized] = useState(false);
  const [callType, setCallType] = useState(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [facingMode, setFacingMode] = useState("user");
  const [remoteName, setRemoteName] = useState("Contact");
  const [connectionMessage, setConnectionMessage] = useState("");
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);

  const overlayVisible = Boolean(incoming || inCall);
  const minimized = callMinimized && overlayVisible && (incoming?.callType || callType) === "video";
  const fullScreen = overlayVisible && !minimized;


  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);

  const preferredAudioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  };

  const unlockRemoteAudio = async ({ fromUserGesture = false } = {}) => {
    try {
      if (fromUserGesture && typeof window !== "undefined") {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          if (!audioContextRef.current) {
            audioContextRef.current = new AudioContextClass();
          }
          if (audioContextRef.current.state === "suspended") {
            await audioContextRef.current.resume();
          }
        }
        audioUnlockedRef.current = true;
      }

      const audioElement = remoteAudioRef.current;
      if (!audioElement) return audioUnlockedRef.current;

      audioElement.autoplay = true;
      audioElement.playsInline = true;
      audioElement.muted = false;
      audioElement.volume = 1;

      if (!audioElement.srcObject) {
        setAudioPlaybackBlocked(false);
        return audioUnlockedRef.current;
      }

      await audioElement.play();
      setAudioPlaybackBlocked(false);
      return true;
    } catch (error) {
      console.warn("Remote audio playback needs a tap:", error);
      setAudioPlaybackBlocked(true);
      return false;
    }
  };

  const ensureCallRoomReady = () =>
    roomJoinerRef.current?.ensure() || Promise.resolve(false);

  useEffect(() => {
    let cancelled = false;

    loadCallIceConfig()
      .then((data) => {
        if (cancelled) return;
        iceServersRef.current = mergeIceServers(
          data?.iceServers,
          defaultIceServers,
        );
      })
      .catch(() => {
        // Calls still have the bundled STUN/TURN fallback while the API wakes.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const prepareCallRoutes = async (pc, lookup = loadCallIceConfig()) => {
    try {
      const data = await lookup;
      if (data) iceServersRef.current = mergeIceServers(data.iceServers, defaultIceServers);
    } catch {
      // A sleeping backend must not prevent trying already available routes.
    }
    if (pcRef.current !== pc || pc.signalingState === "closed") {
      throw new Error("Call cancelled");
    }
    pc.setConfiguration({ ...pc.getConfiguration(), iceServers: iceServersRef.current });
  };

  const findSenderByKind = (pc, kind) =>
    pc?.getSenders?.().find((sender) => sender.track?.kind === kind) || null;

  const installLocalStream = (stream) => {
    localStreamRef.current = stream;

    if (callType === "video" && localVideoRef.current) {
      localVideoRef.current.srcObject = stream;
      localVideoRef.current.muted = true;
      localVideoRef.current.playsInline = true;
      localVideoRef.current.autoplay = true;
      localVideoRef.current.play?.().catch(() => {});
    }
  };

  const replaceLocalAudioTrack = async (audioTrack, audioStream) => {
    const pc = pcRef.current;
    if (!pc || !audioTrack) return false;

    audioTrack.enabled = !userMutedRef.current;

    const sender = findSenderByKind(pc, "audio");
    if (sender) {
      await sender.replaceTrack(audioTrack);
    } else {
      pc.addTrack(audioTrack, audioStream);
    }

    const currentStream = localStreamRef.current;
    if (currentStream) {
      currentStream.getAudioTracks().forEach((oldTrack) => {
        if (oldTrack.id !== audioTrack.id) {
          currentStream.removeTrack(oldTrack);
          oldTrack.onended = null;
          oldTrack.onmute = null;
          oldTrack.stop();
        }
      });
      if (!currentStream.getAudioTracks().some((track) => track.id === audioTrack.id)) {
        currentStream.addTrack(audioTrack);
      }
      installLocalStream(currentStream);
    } else {
      installLocalStream(audioStream);
    }

    return true;
  };

  const repairMicrophone = async (reason = "watchdog", force = false) => {
    const pc = pcRef.current;
    if (!pc || pc.signalingState === "closed") return false;
    if (!callActiveRef.current && !force) return false;
    if (userMutedRef.current) return true;
    if (audioRepairInFlightRef.current) return false;

    const now = Date.now();
    if (!force && now - lastAudioRepairAtRef.current < 5000) return false;

    const currentTrack = localStreamRef.current?.getAudioTracks?.()[0];
    const sender = findSenderByKind(pc, "audio");
    const healthy =
      currentTrack &&
      currentTrack.readyState === "live" &&
      currentTrack.enabled &&
      sender?.track?.id === currentTrack.id;

    if (healthy && !force) return true;

    audioRepairInFlightRef.current = true;
    lastAudioRepairAtRef.current = now;

    try {
      console.warn(`Repairing microphone (${reason})`);
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: preferredAudioConstraints,
        video: false,
      });
      const micTrack = micStream.getAudioTracks()[0];
      if (!micTrack) throw new Error("No microphone track returned");

      micTrack.onended = () => {
        if (callActiveRef.current && !userMutedRef.current) {
          window.setTimeout(() => repairMicrophone("track-ended", true), 250);
        }
      };

      micTrack.onmute = () => {
        if (callActiveRef.current && !userMutedRef.current) {
          window.setTimeout(() => {
            const activeTrack = localStreamRef.current?.getAudioTracks?.()[0];
            if (activeTrack?.muted) repairMicrophone("track-muted", true);
          }, 1500);
        }
      };

      await replaceLocalAudioTrack(micTrack, micStream);
      lastAudioBytesSentRef.current = null;
      stagnantAudioChecksRef.current = 0;
      setConnectionMessage("");
      return true;
    } catch (err) {
      console.error("Microphone repair failed:", err);
      setConnectionMessage("Microphone reconnecting...");
      return false;
    } finally {
      audioRepairInFlightRef.current = false;
    }
  };

  const cleanupCall = () => {
    callAttemptRef.current += 1;
    fastRecoveryUsedRef.current = false;
    clearTimeout(callSetupTimerRef.current);
    callSetupTimerRef.current = null;
    offerPreparationRef.current = null;
    if (connectionAttemptTimeoutRef.current) {
      clearTimeout(connectionAttemptTimeoutRef.current);
      connectionAttemptTimeoutRef.current = null;
    }

    if (disconnectTimeoutRef.current) {
      clearTimeout(disconnectTimeoutRef.current);
      disconnectTimeoutRef.current = null;
    }

    callActiveRef.current = false;
    userMutedRef.current = false;
    audioUnlockedRef.current = false;
    setAudioPlaybackBlocked(false);
    if (audioContextRef.current) {
      audioContextRef.current.close?.().catch(() => {});
      audioContextRef.current = null;
    }
    lastAudioBytesSentRef.current = null;
    stagnantAudioChecksRef.current = 0;
    if (audioWatchdogRef.current) {
      clearInterval(audioWatchdogRef.current);
      audioWatchdogRef.current = null;
    }

    setConnectionMessage("");
    setInCall(false);
    setCallMinimized(false);
    setIncoming(null);
    setCallType(null);
    setMuted(false);
    setCameraOff(false);
    setFacingMode("user");
    setRemoteName("Contact");

    acceptedRef.current = false;
    answeringRef.current = false;
    incomingRoutesRef.current = null;
    answerPreparedPeerRef.current = null;
    setAnswering(false);
    isCallerRef.current = false;
    offerPreparedRef.current = false;
    pendingOfferRef.current = null;
    iceQueueRef.current = [];
    iceRestartInFlightRef.current = false;
    lastIceRestartAtRef.current = 0;
    relayCandidateSeenRef.current = false;
    activeCallTypeRef.current = null;

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }

    if (pcRef.current) {
      pcRef.current.ontrack = null;
      pcRef.current.onicecandidate = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }

    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach((t) => t.stop());
      remoteStreamRef.current = null;
    }

    setRemoteStream(null);

    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
  };

  const armCallSetupDeadline = () => {
    if (callSetupTimerRef.current !== null) return;
    const attemptId = callAttemptRef.current;
    callSetupTimerRef.current = setTimeout(() => {
      callSetupTimerRef.current = null;
      if (callAttemptRef.current !== attemptId) return;
      const pc = pcRef.current;
      if (pc?.connectionState === "connected" || ["connected", "completed"].includes(pc?.iceConnectionState)) return;
      socketRef.current?.emit("signal", { roomId, data: { type: "hangup" } });
      cleanupCall();
      window.alert(callFailureMessage(null, navigator.userAgent));
    }, 30000);
  };

  const armConnectionRecovery = (reason) => {
    if (connectionAttemptTimeoutRef.current) {
      clearTimeout(connectionAttemptTimeoutRef.current);
    }
    const attemptId = callAttemptRef.current;
    const peer = pcRef.current;
    // Try the first stalled negotiation promptly. Later recovery keeps its
    // backoff so a weak link is not torn down and restarted every 3 seconds.
    const delay = fastRecoveryUsedRef.current ? 12000 : 3000;
    connectionAttemptTimeoutRef.current = setTimeout(() => {
      const pc = pcRef.current;
      if (callAttemptRef.current !== attemptId || pc !== peer) return;
      if (
        pc && pc.signalingState !== "closed" &&
        pc.connectionState !== "connected" &&
        pc.iceConnectionState !== "connected" &&
        pc.iceConnectionState !== "completed"
      ) {
        fastRecoveryUsedRef.current = true;
        restartIceAndRenegotiate(reason);
      }
    }, delay);
  };

  const restartIceAndRenegotiate = async (reason = "network-change") => {
    const pc = pcRef.current;
    const socket = socketRef.current;
    if (!pc || !socket || pc.signalingState === "closed") return false;

    const now = Date.now();
    if (
      iceRestartInFlightRef.current ||
      now - lastIceRestartAtRef.current < 3500
    ) {
      return false;
    }

    lastIceRestartAtRef.current = now;
    fastRecoveryUsedRef.current = true;

    if (!isCallerRef.current) {
      socket.emit("signal", {
        roomId,
        data: { type: "ice-restart-request", reason },
      });
      return true;
    }

    if (pc.signalingState !== "stable") return false;

    iceRestartInFlightRef.current = true;
    setConnectionMessage(
      relayCandidateSeenRef.current
        ? "Reconnecting securely…"
        : "Mobile network detected — finding a secure route…",
    );

    try {
      await prepareCallRoutes(pc);
      pc.restartIce?.();

      const nextCallType = activeCallTypeRef.current || "audio";
      const offer = await pc.createOffer({
        iceRestart: true,
        offerToReceiveAudio: true,
        offerToReceiveVideo: nextCallType === "video",
      });
      await pc.setLocalDescription(offer);
      await applyCallBandwidthLimits(pc);

      socket.emit("signal", {
        roomId,
        data: {
          type: "offer",
          offer,
          callType: nextCallType,
          from: myName,
          iceRestart: true,
        },
      });
      armConnectionRecovery("restart-timeout");
      return true;
    } catch (err) {
      console.error("ICE renegotiation failed:", err);
      setConnectionMessage("Call network blocked — retrying…");
      return false;
    } finally {
      iceRestartInFlightRef.current = false;
    }
  };

  const createPC = () => {
    localIceCandidatesRef.current = [];
    const pc = new RTCPeerConnection({
      iceServers: iceServersRef.current,
      bundlePolicy: "max-bundle",
      iceTransportPolicy: "all",
      iceCandidatePoolSize: 4,
    });

    pc.ontrack = (event) => {
      const stream =
        event.streams?.[0] || remoteStreamRef.current || new MediaStream();
      if (!stream.getTracks().some((track) => track.id === event.track.id)) {
        stream.addTrack(event.track);
      }
      remoteStreamRef.current = stream;
      setRemoteStream(stream);
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      localIceCandidatesRef.current.push(event.candidate.toJSON());

      if (event.candidate.type === "relay") {
        relayCandidateSeenRef.current = true;
      }

      socketRef.current?.emit("signal", {
        roomId,
        data: { type: "ice", candidate: event.candidate },
      });
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        clearTimeout(callSetupTimerRef.current);
        callSetupTimerRef.current = null;
        fastRecoveryUsedRef.current = false;
        setConnectionMessage("");
        // Reacquire and reattach the microphone once the peer is connected.
        // This repairs iPhone Home Screen tracks that look live but send no
        // samples after the app switches into the native call audio session.
        repairMicrophone("peer-connected", true).catch(() => {});
        unlockRemoteAudio().catch(() => {});

        if (connectionAttemptTimeoutRef.current) {
          clearTimeout(connectionAttemptTimeoutRef.current);
          connectionAttemptTimeoutRef.current = null;
        }

        if (disconnectTimeoutRef.current) {
          clearTimeout(disconnectTimeoutRef.current);
          disconnectTimeoutRef.current = null;
        }
        return;
      }

      if (pc.connectionState === "connecting" || pc.connectionState === "new") {
        setConnectionMessage("Connecting…");
        return;
      }

      if (pc.connectionState === "disconnected") {
        setConnectionMessage("Reconnecting…");
        restartIceAndRenegotiate("connection-disconnected");

        if (disconnectTimeoutRef.current) {
          clearTimeout(disconnectTimeoutRef.current);
        }

        disconnectTimeoutRef.current = setTimeout(() => {
          restartIceAndRenegotiate("connection-timeout");
          setConnectionMessage("Still reconnecting…");
        }, 25000);

        return;
      }

      if (pc.connectionState === "failed") {
        setConnectionMessage("Reconnecting call…");
        restartIceAndRenegotiate("connection-failed");
        return;
      }

      if (pc.connectionState === "closed") {
        cleanupCall();
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (
        pc.iceConnectionState === "checking" ||
        pc.iceConnectionState === "disconnected"
      ) {
        setConnectionMessage("Connecting…");
        if (pc.iceConnectionState === "disconnected") {
          restartIceAndRenegotiate("ice-disconnected");
        }
        return;
      }

      if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        clearTimeout(callSetupTimerRef.current);
        callSetupTimerRef.current = null;
        setConnectionMessage("");
        return;
      }

      if (pc.iceConnectionState === "failed") {
        setConnectionMessage("Reconnecting call…");
        restartIceAndRenegotiate("ice-failed");
      }
    };

    pcRef.current = pc;
    return pc;
  };

  const startLocalMedia = async (type) => {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection !== "function") {
      throw Object.assign(new Error("Browser calling unavailable"), { name: "CallUnsupportedError" });
    }
    let pc = pcRef.current;
    if (!pc) {
      pc = createPC();
    }

    const currentStream = localStreamRef.current;
    const hasLiveAudio = currentStream
      ?.getAudioTracks?.()
      .some((track) => track.readyState === "live");
    const hasLiveVideo = currentStream
      ?.getVideoTracks?.()
      .some((track) => track.readyState === "live");
    if (hasLiveAudio && (type !== "video" || hasLiveVideo)) {
      return currentStream;
    }

    const constraints =
      type === "video"
        ? {
            audio: preferredAudioConstraints,
            video: callVideoConstraints(facingMode),
          }
        : { audio: preferredAudioConstraints, video: false };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);

    if (pcRef.current !== pc || pc.signalingState === "closed") {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error("Call cancelled");
    }
    localStreamRef.current = stream;

    for (const track of stream.getTracks()) {
      track.enabled = true;
      const sender = findSenderByKind(pc, track.kind);
      if (sender) {
        await sender.replaceTrack(track);
      } else {
        pc.addTrack(track, stream);
      }
    }

    const microphoneTrack = stream.getAudioTracks()[0];
    if (!microphoneTrack || microphoneTrack.readyState !== "live") {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error("Microphone did not start correctly");
    }

    microphoneTrack.onended = () => {
      if (callActiveRef.current && !userMutedRef.current) {
        window.setTimeout(() => repairMicrophone("track-ended", true), 250);
      }
    };

    microphoneTrack.onmute = () => {
      if (callActiveRef.current && !userMutedRef.current) {
        window.setTimeout(() => {
          const activeTrack = localStreamRef.current?.getAudioTracks?.()[0];
          if (activeTrack?.muted) repairMicrophone("track-muted", true);
        }, 1500);
      }
    };

    if (type === "video" && localVideoRef.current) {
      localVideoRef.current.srcObject = stream;
      localVideoRef.current.muted = true;
      localVideoRef.current.playsInline = true;
      localVideoRef.current.autoplay = true;
      localVideoRef.current.play?.().catch(() => {});
    } else if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }

    return stream;
  };

  const handleOffer = async (data) => {
    let pc = pcRef.current;
    if (!pc) {
      pc = createPC();
    }

    const nextCallType = data.callType || "audio";
    activeCallTypeRef.current = nextCallType;
    setCallType(nextCallType);
    setRemoteName(data.from || "Contact");

    if (answerPreparedPeerRef.current !== pc || data.iceRestart) {
      await Promise.all([startLocalMedia(nextCallType), prepareCallRoutes(pc)]);
    }
    await pc.setRemoteDescription(new RTCSessionDescription(data.offer));

    for (const candidate of iceQueueRef.current) {
      await pc.addIceCandidate(candidate).catch(console.warn);
    }
    iceQueueRef.current = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (pcRef.current !== pc || pc.signalingState === "closed") return;

    socketRef.current?.emit("signal", {
      roomId,
      data: { type: "answer", answer },
    });
    void applyCallBandwidthLimits(pc).catch(() => {});

    callActiveRef.current = true;
    setInCall(true);
    setIncoming(null);
    setAnswering(false);
  };

  const startOfferFlow = (type) => {
    if (offerPreparationRef.current) return offerPreparationRef.current;
    const attemptId = callAttemptRef.current;
    const preparation = (async () => {
      if (
        offerPreparedRef.current &&
        pcRef.current?.localDescription?.type === "offer"
      ) {
        return true;
      }

      const roomReady = await ensureCallRoomReady();
      if (callAttemptRef.current !== attemptId) throw new Error("Call cancelled");
      if (!roomReady) {
        throw new Error("Call signaling room is unavailable");
      }

      activeCallTypeRef.current = type;
      let pc = pcRef.current;
      if (!pc) {
        pc = createPC();
      }

      await Promise.all([startLocalMedia(type), prepareCallRoutes(pc)]);
      if (callAttemptRef.current !== attemptId || pcRef.current !== pc) throw new Error("Call cancelled");

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: type === "video",
      });

      try {
        await pc.setLocalDescription(offer);
        await applyCallBandwidthLimits(pc);
        offerPreparedRef.current = true;

        socketRef.current?.emit("signal", {
          roomId,
          data: {
            type: "offer",
            offer,
            callType: type,
            from: myName,
          },
        });
        return true;
      } catch (err) {
        offerPreparedRef.current = false;
        throw err;
      }

    })();
    offerPreparationRef.current = preparation;
    const release = () => {
      if (offerPreparationRef.current === preparation) offerPreparationRef.current = null;
    };
    preparation.then(release, release);
    return preparation;
  };

  useEffect(() => {
    const s = io(API_BASE, {
      transports: callTransports(navigator.userAgent),
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 400,
      reconnectionDelayMax: 6000,
      randomizationFactor: 0.4,
      timeout: 8000,
      forceNew: false,
    });

    socketRef.current = s;
    const joiner = createRoomJoiner(s, roomId, { onReady: setJoinedRoom });
    roomJoinerRef.current = joiner;
    const joinCurrentRoom = () => { joiner.ensure(); };
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      if (!s.connected) s.connect();
      joiner.ensure();
    };
    const onCallPolicy = (policy) => setCallsEnabled(policy?.callsEnabled !== false);
    const onEngineOff = () => window.dispatchEvent(new Event("sayup:engine-off"));
    s.on("room-call-policy", onCallPolicy);
    s.on("engine-off", onEngineOff);
    s.on("connect", joinCurrentRoom);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    if (s.connected) joinCurrentRoom();

    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      s.off("connect", joinCurrentRoom);
      s.off("room-call-policy", onCallPolicy);
      s.off("engine-off", onEngineOff);
      joiner.dispose();
      if (roomJoinerRef.current === joiner) roomJoinerRef.current = null;
      if (roomId && s.connected) s.emit("leave-room", { roomId });
      s.disconnect();
      socketRef.current = null;
      cleanupCall();
      setJoinedRoom(false);
    };
  }, [roomId]);

  useEffect(() => {
    const s = socketRef.current;
    if (!s) return;

    const onSignal = async (data) => {
      const attemptId = callAttemptRef.current;
      try {
        if (data.type === "call") {
          if (answeringRef.current || callActiveRef.current) return;
          incomingRoutesRef.current ??= loadCallIceConfig().catch(() => null);
          setIncoming({
            callType: data.callType,
            from: data.from || "Contact",
          });
          setRemoteName(data.from || "Contact");
          setCallType(data.callType || "audio");
          return;
        }

        if (data.type === "accept") {
          if (isCallerRef.current) {
            acceptedRef.current = true;
            armCallSetupDeadline();
            if (!offerPreparedRef.current) {
              await startOfferFlow(data.callType || "audio");
            } else if (!data.offerReady) {
              const preparedOffer = pcRef.current?.localDescription;
              if (preparedOffer?.type === "offer") {
                socketRef.current?.emit("signal", {
                  roomId,
                  data: {
                    type: "offer",
                    offer: preparedOffer,
                    callType: data.callType || "audio",
                    from: myName,
                  },
                });
                // A peer who joined after ringing missed the trickled ICE
                // candidates. Replay them with the cached offer immediately.
                for (const candidate of localIceCandidatesRef.current) {
                  socketRef.current?.emit("signal", {
                    roomId,
                    data: { type: "ice", candidate },
                  });
                }
              }
            }
            setConnectionMessage("Connecting…");
          }
          return;
        }

        if (data.type === "ice-restart-request") {
          if (isCallerRef.current) {
            await restartIceAndRenegotiate("peer-requested");
          }
          return;
        }

        if (data.type === "offer") {
          if (!acceptedRef.current) {
            pendingOfferRef.current = data;
            return;
          }

          await handleOffer(data);
          return;
        }

        if (data.type === "answer") {
          const pc = pcRef.current;
          if (!pc) return;

          await pc.setRemoteDescription(new RTCSessionDescription(data.answer));

          for (const candidate of iceQueueRef.current) {
            await pc.addIceCandidate(candidate).catch(console.warn);
          }
          iceQueueRef.current = [];

          if (pcRef.current !== pc || pc.signalingState === "closed") return;
          armConnectionRecovery("initial-connect-timeout");
          callActiveRef.current = true;
          setInCall(true);
          return;
        }

        if (data.type === "ice") {
          const pc = pcRef.current;
          const candidate = new RTCIceCandidate(data.candidate);

          if (!pc || !pc.remoteDescription) {
            iceQueueRef.current.push(candidate);
          } else {
            await pc.addIceCandidate(candidate).catch(console.warn);
          }
          return;
        }

        if (data.type === "hangup") {
          cleanupCall();
        }
      } catch (err) {
        if (callAttemptRef.current !== attemptId) return;
        console.error("Signal error:", err);
        if ((data.type === "accept" || data.type === "offer") && !data.iceRestart) {
          s.emit("signal", { roomId, data: { type: "hangup" } });
          cleanupCall();
          window.alert(callFailureMessage(err, navigator.userAgent));
        }
      }
    };

    s.on("signal", onSignal);
    return () => s.off("signal", onSignal);
    // Signal handlers read the current call refs; reconnect only when identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, myName]);

  useLayoutEffect(() => {
    if (!fullScreen) return undefined;
    onFullscreenChange?.(true);
    if (document.activeElement?.closest(".private-room-message-composer")) {
      document.activeElement.blur();
    }
    return () => onFullscreenChange?.(false);
  }, [fullScreen, onFullscreenChange]);

  useEffect(() => {
    callActiveRef.current = inCall;

    if (!inCall) {
      if (audioWatchdogRef.current) {
        clearInterval(audioWatchdogRef.current);
        audioWatchdogRef.current = null;
      }
      lastAudioBytesSentRef.current = null;
      stagnantAudioChecksRef.current = 0;
      return undefined;
    }

    const checkOutgoingAudio = async () => {
      const pc = pcRef.current;
      if (!pc || pc.connectionState === "closed" || userMutedRef.current) return;

      const track = localStreamRef.current?.getAudioTracks?.()[0];
      const sender = findSenderByKind(pc, "audio");

      if (!track || track.readyState !== "live" || !track.enabled || !sender?.track) {
        await repairMicrophone("missing-or-dead-track", true);
        return;
      }

      try {
        const stats = await pc.getStats();
        let bytesSent = null;
        stats.forEach((report) => {
          if (
            report.type === "outbound-rtp" &&
            !report.isRemote &&
            (report.kind === "audio" || report.mediaType === "audio")
          ) {
            bytesSent = Number(report.bytesSent || 0);
          }
        });

        if (bytesSent === null) return;

        if (lastAudioBytesSentRef.current === null || bytesSent > lastAudioBytesSentRef.current) {
          stagnantAudioChecksRef.current = 0;
        } else {
          stagnantAudioChecksRef.current += 1;
        }

        lastAudioBytesSentRef.current = bytesSent;

        if (stagnantAudioChecksRef.current >= 2) {
          stagnantAudioChecksRef.current = 0;
          await repairMicrophone("no-outbound-audio", true);
        }
      } catch (err) {
        console.warn("Audio watchdog stats check failed:", err);
      }
    };

    repairMicrophone("call-connected", false).catch(() => {});
    audioWatchdogRef.current = window.setInterval(checkOutgoingAudio, 4000);

    const recoverAfterResume = () => {
      if (document.visibilityState === "visible" && callActiveRef.current && !userMutedRef.current) {
        window.setTimeout(() => repairMicrophone("app-resumed", true), 500);
      }
    };

    document.addEventListener("visibilitychange", recoverAfterResume);
    window.addEventListener("focus", recoverAfterResume);

    return () => {
      document.removeEventListener("visibilitychange", recoverAfterResume);
      window.removeEventListener("focus", recoverAfterResume);
      if (audioWatchdogRef.current) {
        clearInterval(audioWatchdogRef.current);
        audioWatchdogRef.current = null;
      }
    };
    // The microphone repair routine intentionally reads live call refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inCall]);

  useEffect(() => {
    if (!remoteStream) return;
    if (!overlayVisible) return;

    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream;
      void unlockRemoteAudio();
    }

    const video = remoteVideoRef.current;
    if (!video) return;
    if (callType !== "video") {
      video.srcObject = null;
      return;
    }

    video.srcObject = remoteStream;
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.play().catch(err => console.warn("Remote video playback failed:", err));
  }, [remoteStream, callType, overlayVisible]);

  useEffect(() => {
    if (!localStreamRef.current) return;
    if (!localVideoRef.current) return;
    if (!overlayVisible) return;

    if (callType === "video") {
      localVideoRef.current.srcObject = localStreamRef.current;
      localVideoRef.current.muted = true;
      localVideoRef.current.playsInline = true;
      localVideoRef.current.autoplay = true;

      localVideoRef.current.play().catch((err) => {
        console.error("Local video play failed:", err);
      });
    } else {
      localVideoRef.current.srcObject = null;
    }
  }, [overlayVisible, inCall, callType, cameraOff]);

  const startCall = async (type) => {
    if (!socketRef.current) {
      alert("Connecting… tap Call again in a moment.");
      return;
    }

    if (!callsEnabled || inCall) return;

    cleanupCall();
    const attemptId = callAttemptRef.current;
    const isCurrentAttempt = () => callAttemptRef.current === attemptId;
    unlockRemoteAudio({ fromUserGesture: true }).catch(() => {});

    try {
      setCallType(type);
      activeCallTypeRef.current = type;
      setRemoteName("Contact");
      setConnectionMessage("Waiting for answer…");
      setInCall(true);
      isCallerRef.current = true;
      acceptedRef.current = false;
      pendingOfferRef.current = null;
      iceQueueRef.current = [];

      // Request media directly from the user's tap. iOS/Safari can reject a
      // delayed getUserMedia call when it is started later by a socket event.
      const [, roomReady] = await Promise.all([
        startLocalMedia(type),
        ensureCallRoomReady(),
      ]);
      if (!isCurrentAttempt()) return;
      if (!roomReady) {
        throw new Error("Call signaling room is unavailable");
      }

      const ringOnce = () =>
        new Promise((resolve) => {
          const socket = socketRef.current;
          if (!socket) {
            resolve({ ok: false });
            return;
          }
          socket.timeout(CALL_SIGNAL_ACK_TIMEOUT_MS).emit(
            "signal",
            {
              roomId,
              data: {
                type: "call",
                callType: type,
                from: myName,
              },
            },
            (signalError, result) => {
              if (result?.code === "CALLS_DISABLED") {
                setCallsEnabled(false);
                if (isCurrentAttempt()) cleanupCall();
              }
              if (signalError || !result?.ok) {
                resolve({ ok: false });
                return;
              }
              resolve(result);
            },
          );
        });

      let result = { ok: false, recipients: 0 };
      let routePreparation = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!isCurrentAttempt()) return;
        const ringResult = ringOnce();
        if (!routePreparation) {
          // Prepare media, ICE and the WebRTC offer while the other phone is
          // ringing. Answering then completes an already-started connection.
          routePreparation = startOfferFlow(type).catch((err) => {
            if (!isCurrentAttempt()) return false;
            offerPreparedRef.current = false;
            console.warn("Call route preparation failed", err);
            return false;
          });
        }
        result = await ringResult;
        if (!isCurrentAttempt() || acceptedRef.current || pcRef.current?.connectionState === "connected") return;
        if (result.ok && result.recipients > 0) break;
        if (attempt < 2) {
          setConnectionMessage(
            result.ok
              ? "Waiting for the other person to come online…"
              : "Slow network — retrying call…",
          );
          await wait(700 + attempt * 300);
          if (!isCurrentAttempt()) return;
          await ensureCallRoomReady();
        }
      }

      await routePreparation;
      if (!isCurrentAttempt() || acceptedRef.current || pcRef.current?.connectionState === "connected") return;

      if (!result.ok) throw new Error("Unable to reach the call server");

      setConnectionMessage(
        result.recipients > 0
          ? "Ringing…"
          : "Waiting for the other person to open this room…",
      );
    } catch (err) {
      if (!isCurrentAttempt()) return;
      console.error("startCall failed", err);
      cleanupCall();
      window.alert(callFailureMessage(err, navigator.userAgent));
    }
  };

  const answerCall = async () => {
    if (!callsEnabled || !incoming || answeringRef.current) return;
    answeringRef.current = true;
    setAnswering(true);
    const attemptId = callAttemptRef.current;
    const type = incoming.callType || "audio";

    try {
      unlockRemoteAudio({ fromUserGesture: true }).catch(() => {});
      setConnectionMessage("Connecting…");
      armCallSetupDeadline();

      const mediaReady = startLocalMedia(type);
      const pc = pcRef.current;
      const routesReady = prepareCallRoutes(pc, incomingRoutesRef.current ?? undefined);
      const accept = ensureCallRoomReady().then(roomReady => {
        if (callAttemptRef.current !== attemptId) return;
        if (!roomReady) throw new Error("Call signaling room is unavailable");
        socketRef.current?.emit("signal", {
          roomId,
          data: { type: "accept", callType: type, offerReady: Boolean(pendingOfferRef.current) },
        });
      });
      await Promise.all([mediaReady, routesReady, accept]);
      if (callAttemptRef.current !== attemptId || pcRef.current !== pc) return;

      answerPreparedPeerRef.current = pc;
      acceptedRef.current = true;
      const offer = pendingOfferRef.current;
      pendingOfferRef.current = null;
      if (offer) await handleOffer(offer);
    } catch (err) {
      if (callAttemptRef.current !== attemptId) return;
      console.error("answerCall failed", err);
      socketRef.current?.emit("signal", { roomId, data: { type: "hangup" } });
      cleanupCall();
      window.alert(callFailureMessage(err, navigator.userAgent));
    }
  };

  const declineCall = () => {
    socketRef.current?.emit("signal", {
      roomId,
      data: { type: "hangup" },
    });
    cleanupCall();
  };

  const hangup = () => {
    socketRef.current?.emit("signal", {
      roomId,
      data: { type: "hangup" },
    });
    cleanupCall();
  };

  const toggleMute = async () => {
    const nextMuted = !userMutedRef.current;
    userMutedRef.current = nextMuted;
    setMuted(nextMuted);

    const stream = localStreamRef.current;
    const audioTracks = stream?.getAudioTracks?.() || [];

    if (nextMuted) {
      audioTracks.forEach((track) => {
        track.enabled = false;
      });
      return;
    }

    if (!audioTracks.length || audioTracks[0].readyState !== "live") {
      await repairMicrophone("manual-unmute", true);
      return;
    }

    audioTracks.forEach((track) => {
      track.enabled = true;
    });

    const sender = findSenderByKind(pcRef.current, "audio");
    if (!sender?.track || sender.track.id !== audioTracks[0].id) {
      await repairMicrophone("manual-unmute-sender", true);
    }
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    if (!stream) return;

    const nextCameraOff = !cameraOff;
    stream.getVideoTracks().forEach((track) => {
      track.enabled = !nextCameraOff;
    });
    setCameraOff(nextCameraOff);
  };

  const switchCamera = async () => {
    if (callType !== "video" || cameraOff) return;

    const currentStream = localStreamRef.current;
    const pc = pcRef.current;
    if (!currentStream || !pc) return;

    const nextFacingMode = facingMode === "user" ? "environment" : "user";

    try {
      const replacementStream = await navigator.mediaDevices.getUserMedia({
        video: callVideoConstraints(nextFacingMode),
        audio: false,
      });
      const replacementTrack = replacementStream.getVideoTracks()[0];
      if (!replacementTrack) return;

      const sender = pc.getSenders().find((item) => item.track?.kind === "video");
      if (sender) await sender.replaceTrack(replacementTrack);

      currentStream.getVideoTracks().forEach((track) => {
        currentStream.removeTrack(track);
        track.stop();
      });
      currentStream.addTrack(replacementTrack);
      localStreamRef.current = currentStream;
      setFacingMode(nextFacingMode);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = currentStream;
        localVideoRef.current.play?.().catch(() => {});
      }
    } catch (err) {
      console.error("switch camera failed", err);
      alert("Could not switch camera. Your device/browser may not expose a second camera.");
    }
  };

  const shareScreen = async () => {
    try {
      if (!pcRef.current) return;

      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
      });

      screenStreamRef.current = displayStream;

      const screenTrack = displayStream.getVideoTracks()[0];
      const sender = pcRef.current
        .getSenders()
        .find((s) => s.track?.kind === "video");

      if (sender && screenTrack) {
        await sender.replaceTrack(screenTrack);
      }

      screenTrack.onended = async () => {
        const cameraTrack = localStreamRef.current?.getVideoTracks?.()[0];
        if (sender && cameraTrack) {
          await sender.replaceTrack(cameraTrack);
        }
        displayStream.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      };
    } catch (err) {
      console.error("screen share failed", err);
    }
  };

  return (
    <div className="room-call-container">
      <CallHeader
        room={displayRoomId || roomId}
        callsEnabled={callsEnabled}
        onStartAudio={() => startCall("audio")}
        onStartVideo={() => startCall("video")}
        inCall={inCall}
        callType={callType}
        joinedRoom={joinedRoom}
        onExitRoom={onExitRoom}
        onOpenSupport={onOpenSupport}
        onClearChat={onClearChat}
        clearingChat={clearingChat}
        onOpenV2={onOpenV2}
      />

      <CallOverlay
        visible={overlayVisible}
        minimized={minimized}
        onToggleMinimized={() => setCallMinimized(current => !current)}
        inCall={inCall}
        incoming={incoming}
        callType={incoming?.callType || callType}
        remoteName={incoming?.from || remoteName}
        connectionMessage={connectionMessage}
        localVideoRef={localVideoRef}
        remoteVideoRef={remoteVideoRef}
        remoteAudioRef={remoteAudioRef}
        onAnswer={answerCall}
        answering={answering}
        onDecline={declineCall}
        onHangup={hangup}
        onToggleMute={toggleMute}
        onToggleCamera={toggleCamera}
        onSwitchCamera={switchCamera}
        onShareScreen={shareScreen}
        onOpenSupport={onOpenSupport}
        muted={muted}
        cameraOff={cameraOff}
        remoteStream={remoteStream}
        facingMode={facingMode}
        audioPlaybackBlocked={audioPlaybackBlocked}
        onResumeAudio={() => unlockRemoteAudio({ fromUserGesture: true })}
      />
    </div>
  );
}

const inputClass = "admin-field";

function formatDate(value) {
  if (!value) return "N/A";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString();
}

function formatDateTime(value, timeZone) {
  if (!value) return "N/A";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  if (timeZone) {
    const options = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    try {
      return date.toLocaleString(undefined, { ...options, timeZone });
    } catch {
      return date.toLocaleString(undefined, { ...options, timeZone: "UTC" });
    }
  }
  return date.toLocaleString();
}

function deviceType(deviceName = "") {
  const value = String(deviceName).toLowerCase();
  if (/iphone|ipad|ios/.test(value)) return "iOS";
  if (/android/.test(value)) return "Android";
  if (/macintosh|mac os|macbook/.test(value)) return "Mac";
  if (/windows/.test(value)) return "Windows";
  if (/linux/.test(value)) return "Linux";
  return "Other";
}

function StatCard({ label, value, accent, onClick, subtitle }) {
  return (
    <button
      type="button"
      className="admin-stat-card"
      style={{ "--accent": accent }}
      onClick={onClick}
    >
      <span className="admin-stat-value">{value}</span>
      <span className="admin-stat-label">{label}</span>
      {subtitle ? <span className="admin-stat-subtitle">{subtitle}</span> : null}
    </button>
  );
}

function EmptyState({ children }) {
  return <div className="admin-empty">{children}</div>;
}

function AdminDashboard({ API_BASE, onBack }) {
  const [adminPin, setAdminPin] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [engineSaving, setEngineSaving] = useState(false);
  const [engineWarning, setEngineWarning] = useState("");
  const [isAdminOnline, setIsAdminOnline] = useState(() => navigator.onLine);
  const [activeView, setActiveView] = useState(() => adminViewFromHash(window.location.hash));
  const headingRef = useRef(null);
  const showOverview = activeView === "overview";
  const [search, setSearch] = useState("");
  const [seenAlertsAt, setSeenAlertsAt] = useState(() => Number(readLocalJson("sayup_admin_alerts_seen_at", 0)) || 0);

  const [dashboard, setDashboard] = useState({
    totalUsers: 0,
    onlineNow: 0,
    joinedThisWeek: 0,
    countries: 0,
    activeUsers: 0,
    expiredUsers: 0,
    pendingPayments: 0,
    openSupport: 0,
    closedSupport: 0,
    totalRooms: 0,
    totalDevices: 0,
    topCountries: [],
    deviceSummary: [],
  });

  const [users, setUsers] = useState([]);
  const [devices, setDevices] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [savingRoomCalls, setSavingRoomCalls] = useState({});
  const [payments, setPayments] = useState([]);
  const [support, setSupport] = useState([]);
  const [plans, setPlans] = useState(() => {
    const savedPlans = readLocalJson("sayup_public_plans", []);
    return Array.isArray(savedPlans) ? savedPlans : [];
  });
  const [currencySettings, setCurrencySettings] = useState({
    currencyCode: "AED",
    currencyName: "UAE Dirham",
  });
  const [userDrafts, setUserDrafts] = useState({});
  const [planDrafts, setPlanDrafts] = useState({});
  const [replyDrafts, setReplyDrafts] = useState({});
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState([]);
  const [selectedRoomIds, setSelectedRoomIds] = useState([]);
  const [adminDeleteKey, setAdminDeleteKey] = useState("");
  const accessAlerts = dashboard.accessAlerts || [];
  const latestAlertAt = Date.parse(accessAlerts[0]?.createdAt) || 0;
  const unreadAlerts = activeView === "access_alerts" ? 0 : accessAlerts.filter(alert =>
    Date.parse(alert.createdAt) > seenAlertsAt,
  ).length;

  const markAlertsSeen = useCallback(() => {
    if (!latestAlertAt) return;
    setSeenAlertsAt(current => Math.max(current, latestAlertAt));
    try {
      const stored = Number(readLocalJson("sayup_admin_alerts_seen_at", 0)) || 0;
      if (latestAlertAt > stored) localStorage.setItem("sayup_admin_alerts_seen_at", String(latestAlertAt));
    } catch { /* Keep the current session's value. */ }
  }, [latestAlertAt]);

  useEffect(() => {
    const restoreView = () => {
      const nextView = adminViewFromHash(window.location.hash);
      if (activeView === "access_alerts" || nextView === "access_alerts") markAlertsSeen();
      setActiveView(nextView);
    };
    window.addEventListener("popstate", restoreView);
    window.addEventListener("hashchange", restoreView);
    return () => {
      window.removeEventListener("popstate", restoreView);
      window.removeEventListener("hashchange", restoreView);
    };
  }, [activeView, markAlertsSeen]);

  useLayoutEffect(() => {
    if (!authenticated) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    headingRef.current?.focus({ preventScroll: true });
  }, [authenticated, activeView]);

  const headers = useMemo(
    () => ({
      "Content-Type": "application/json",
      "x-admin-pin": adminPin,
    }),
    [adminPin]
  );

  useEffect(() => {
    const handleOnline = () => setIsAdminOnline(true);
    const handleOffline = () => setIsAdminOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  async function request(path, options = {}) {
    if (!navigator.onLine) {
      const offlineError = new Error(
        "Admin is offline. Restore the internet connection and try again.",
      );
      offlineError.code = "ADMIN_OFFLINE";
      throw offlineError;
    }

    const response = await apiFetch(
      `${API_BASE}${path}`,
      {
        ...options,
        headers: {
          ...headers,
          ...(options.headers || {}),
        },
      },
      { retries: 1, timeoutMs: 30000 },
    );

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Request failed");
    }
    return data;
  }

  async function updateEngine(enabled) {
    if (engineSaving) return;
    if (!enabled && dashboard.engineEnabled && !window.confirm("Turn off Sayup? The public link will close and active calls will end.")) return;
    setEngineSaving(true);
    setEngineWarning("");
    try {
      const result = await request("/api/admin/engine", { method: "PUT", body: JSON.stringify({ enabled }) });
      setDashboard(current => ({ ...current, engineEnabled: result.enabled }));
      setEngineWarning(result.warning || "");
    } catch (error) {
      setEngineWarning(error.message);
      void request("/api/admin/dashboard").then(setDashboard).catch(() => {});
    } finally {
      setEngineSaving(false);
    }
  }

  function buildUserDrafts(nextUsers) {
    setUserDrafts(
      nextUsers.reduce((acc, user) => {
        acc[user.id] = {
          username: user.username || "",
          contact: user.contact || "",
          accessKey: user.accessKey || "",
          subscriptionEnd: user.subscriptionEnd || "",
          deviceLimit: user.deviceLimit || 2,
          status: user.status || "active",
          subscriptionStatus: user.subscriptionStatus || "active",
        };
        return acc;
      }, {})
    );
  }

  async function loadAll() {
    if (!adminPin.trim()) {
      alert("Enter admin PIN");
      return;
    }

    if (!navigator.onLine) {
      setIsAdminOnline(false);
      alert("Admin is offline. In Chrome DevTools, change Offline to No throttling, then try again.");
      return;
    }

    setLoading(true);
    try {
      const [dashboardData, usersData, devicesData, roomsData, paymentsData, supportData, plansData, paymentSettingsData] =
        await Promise.all([
          request("/api/admin/dashboard"),
          request("/api/admin/users"),
          request("/api/admin/devices"),
          request("/api/admin/rooms"),
          request("/api/admin/payments"),
          request("/api/admin/support"),
          request("/api/plans"),
          request("/api/payment-settings"),
        ]);

      const nextUsers = Array.isArray(usersData) ? usersData : [];
      const nextPlans = Array.isArray(plansData) ? plansData : [];

      setDashboard(dashboardData);
      setUsers(nextUsers);
      setDevices(Array.isArray(devicesData) ? devicesData : []);
      setRooms(Array.isArray(roomsData) ? roomsData : []);
      setPayments(Array.isArray(paymentsData) ? paymentsData : []);
      setSupport(Array.isArray(supportData) ? supportData : []);
      setPlans(nextPlans);
      setCurrencySettings({
        currencyCode: paymentSettingsData.currencyCode || "AED",
        currencyName: paymentSettingsData.currencyName || "UAE Dirham",
      });
      setSelectedUserIds([]);
      setSelectedDeviceIds([]);
      setSelectedRoomIds([]);
      buildUserDrafts(nextUsers);
      setPlanDrafts(
        nextPlans.reduce((acc, plan) => {
          acc[plan.id] = {
            name: plan.name || "",
            price: plan.price ?? 0,
            days: plan.days ?? 30,
            active: plan.active !== false,
          };
          return acc;
        }, {})
      );
      setAuthenticated(true);
    } catch (error) {
      if (error?.code !== "ADMIN_OFFLINE") setAuthenticated(false);
      alert(error.message || "Failed to load admin data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!authenticated) return undefined;
    const refreshDashboard = () => {
      if (!navigator.onLine || document.hidden) return;
      request("/api/admin/dashboard")
        .then(setDashboard)
        .catch(() => {});
    };
    const id = setInterval(refreshDashboard, 30000);
    document.addEventListener("visibilitychange", refreshDashboard);
    window.addEventListener("online", refreshDashboard);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", refreshDashboard);
      window.removeEventListener("online", refreshDashboard);
    };
    // request uses the current PIN already listed above; recreating the timer on
    // every render would make the dashboard refresh unstable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, adminPin]);

  const normalizedSearch = search.trim().toLowerCase();

  const filteredUsers = users.filter((user) => {
    if (!normalizedSearch) return true;
    return [user.username, user.contact, user.accessKey, user.subscriptionStatus, user.status]
      .some((value) => String(value || "").toLowerCase().includes(normalizedSearch));
  });

  const onlineUsers = users.filter((user) => user.isOnline);
  const joinedThisWeekUsers = users.filter((user) => user.joinedThisWeek);
  const expiredUsers = users.filter((user) => user.subscriptionStatus === "expired");
  const activeUsers = users.filter(
    (user) => user.status === "active" && user.subscriptionStatus !== "expired"
  );
  const pendingPayments = payments.filter((payment) => payment.status === "pending");
  const openSupport = support.filter(
    (ticket) => !["closed", "solved", "archived"].includes(ticket.status)
  );
  const closedSupport = support.filter(
    (ticket) => ticket.status === "closed"
  );

  async function saveUser(userId) {
    const draft = userDrafts[userId];
    if (!draft) return;
    try {
      await request(`/api/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...draft,
          deviceLimit: Number(draft.deviceLimit) || 2,
        }),
      });
      await loadAll();
      alert("User updated");
    } catch (error) {
      alert(error.message);
    }
  }

  async function extendUser(userId, days) {
    try {
      await request(`/api/admin/users/${userId}/extend`, {
        method: "POST",
        body: JSON.stringify({ days }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function removeDevice(deviceId) {
    if (!window.confirm("Delete this device permanently? The device will disappear immediately and may log in again if the Access Key still has space.")) return;
    try {
      await request(`/api/admin/devices/${encodeURIComponent(deviceId)}`, {
        method: "DELETE",
      });
      setDevices((current) => current.filter((device) => device.id !== deviceId));
      setSelectedDeviceIds((current) => current.filter((id) => id !== deviceId));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleDeviceSelection(deviceId) {
    setSelectedDeviceIds((current) =>
      current.includes(deviceId)
        ? current.filter((id) => id !== deviceId)
        : [...current, deviceId]
    );
  }

  function toggleAllDevices() {
    const ids = devices.map((device) => device.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedDeviceIds.includes(id));
    setSelectedDeviceIds(allSelected ? [] : ids);
  }

  async function deleteSelectedDevices() {
    if (!selectedDeviceIds.length) {
      alert("Select at least one device");
      return;
    }
    if (!window.confirm(`Delete ${selectedDeviceIds.length} selected device(s) permanently?`)) return;
    try {
      await request("/api/admin/devices/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ deviceIds: selectedDeviceIds }),
      });
      setDevices((current) => current.filter((device) => !selectedDeviceIds.includes(device.id)));
      setSelectedDeviceIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllDevices() {
    if (!devices.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${devices.length} devices permanently?`)) return;
    try {
      await request("/api/admin/devices/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setDevices([]);
      setSelectedDeviceIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function toggleRoomCalls(room) {
    setSavingRoomCalls(current => ({ ...current, [room.id]: true }));
    try {
      const { callsEnabled } = await request(`/api/admin/rooms/${encodeURIComponent(room.id)}/calls`, {
        method: "PATCH",
        body: JSON.stringify({ callsEnabled: room.callsEnabled === false }),
      });
      setRooms(current => current.map(item => item.id === room.id ? { ...item, callsEnabled } : item));
    } catch (error) {
      alert(error.message);
    } finally {
      setSavingRoomCalls(current => ({ ...current, [room.id]: false }));
    }
  }

  async function deleteRoom(roomId) {
    if (!window.confirm(`Delete room ${roomId}?`)) return;
    try {
      await request(`/api/admin/rooms/${encodeURIComponent(roomId)}`, {
        method: "DELETE",
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleRoomSelection(roomId) {
    setSelectedRoomIds((current) =>
      current.includes(roomId)
        ? current.filter((id) => id !== roomId)
        : [...current, roomId]
    );
  }

  function toggleAllRooms() {
    const ids = rooms.map((room) => room.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedRoomIds.includes(id));
    setSelectedRoomIds(allSelected ? [] : ids);
  }

  async function deleteSelectedRooms() {
    if (!selectedRoomIds.length) {
      alert("Select at least one room");
      return;
    }
    if (!window.confirm(`Delete ${selectedRoomIds.length} selected room(s)? Their Stream channels and messages will also be deleted.`)) return;
    try {
      await request("/api/admin/rooms/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ roomIds: selectedRoomIds }),
      });
      setRooms((current) => current.filter((room) => !selectedRoomIds.includes(room.id)));
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllRooms() {
    if (!rooms.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${rooms.length} rooms across every Access Key? Stream channels and messages will also be deleted.`)) return;
    try {
      await request("/api/admin/rooms/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setRooms([]);
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleUserSelection(userId) {
    setSelectedUserIds((current) =>
      current.includes(userId)
        ? current.filter((id) => id !== userId)
        : [...current, userId]
    );
  }

  function toggleAllVisibleUsers() {
    const ids = userListForView.map((user) => user.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedUserIds.includes(id));
    setSelectedUserIds(allSelected ? [] : ids);
  }

  async function deleteSelectedUsers() {
    if (!selectedUserIds.length) {
      alert("Select at least one user");
      return;
    }
    if (!window.confirm(
      `Delete ${selectedUserIds.length} selected user(s)? Their Access Keys, rooms, Stream channels, devices and support records will also be deleted.`
    )) return;
    try {
      await request("/api/admin/users/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ userIds: selectedUserIds }),
      });
      setUsers((current) => current.filter((user) => !selectedUserIds.includes(user.id)));
      setSelectedUserIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteOneUser(userId, username) {
    if (!window.confirm(`Delete ${username || "this user"}? Their Access Key, devices, rooms, Stream channels and support records will also be deleted.`)) return;
    try {
      await request(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      setUsers((current) => current.filter((user) => user.id !== userId));
      setSelectedUserIds((current) => current.filter((id) => id !== userId));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllUsers() {
    if (!users.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${users.length} users? This also deletes all Access Keys, devices, rooms, Stream channels and support records.`)) return;
    try {
      await request("/api/admin/users/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setUsers([]);
      setDevices([]);
      setRooms([]);
      setSelectedUserIds([]);
      setSelectedDeviceIds([]);
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function approvePayment(paymentId) {
    if (!window.confirm("Approve payment and generate Access Key?")) return;
    try {
      const result = await request(`/api/admin/payments/${paymentId}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      alert(`Approved. Access Key: ${result.accessKey || result.user?.accessKey}`);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function rejectPayment(paymentId) {
    const reason = window.prompt("Rejection reason", "Payment not verified");
    if (reason === null) return;
    try {
      await request(`/api/admin/payments/${paymentId}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function replySupport(requestId) {
    const message = String(replyDrafts[requestId] || "").trim();
    if (!message) {
      alert("Write a reply first");
      return;
    }
    try {
      await request(`/api/admin/support/${requestId}/reply`, {
        method: "POST",
        body: JSON.stringify({ message }),
      });
      setReplyDrafts((current) => ({ ...current, [requestId]: "" }));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function updateTicketStatus(requestId, status) {
    try {
      await request(`/api/admin/support/${requestId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function savePlan(planId) {
    const draft = planDrafts[planId];
    if (!draft) return;
    try {
      await request(`/api/admin/plans/${planId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: draft.name,
          price: Number(draft.price),
          days: Number(draft.days),
          active: Boolean(draft.active),
        }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function saveCurrencySettings() {
    const currencyCode = currencySettings.currencyCode.trim().toUpperCase();
    const currencyName = currencySettings.currencyName.trim();

    if (!currencyCode || !currencyName) {
      alert("Enter a 3-letter currency code and the currency name");
      return;
    }

    try {
      const result = await request("/api/admin/payment-settings", {
        method: "PATCH",
        body: JSON.stringify({ currencyCode, currencyName }),
      });
      setCurrencySettings({
        currencyCode: result.currencyCode,
        currencyName: result.currencyName,
      });
      alert("Currency updated everywhere");
    } catch (error) {
      alert(error.message);
    }
  }

  function openView(view) {
    if (view === activeView) return;
    if (view === "access_alerts" || activeView === "access_alerts") markAlertsSeen();
    const nextView = navigateAdminView(window, view);
    if (nextView) setActiveView(nextView);
  }

  const userListForView =
    activeView === "online"
      ? onlineUsers
      : activeView === "joined"
        ? joinedThisWeekUsers
        : activeView === "expired"
          ? expiredUsers
          : activeView === "active"
            ? activeUsers
            : filteredUsers;

  return (
    <div className="admin-page-shell">
      <main className="admin-dashboard">
        <header className="admin-topbar">
          <h1 id="admin-page-heading" ref={headingRef} tabIndex={-1}>
            {authenticated ? adminViewTitles[activeView] : adminViewTitles.overview}
          </h1>
          <button type="button" className="admin-back-button" onClick={showOverview ? onBack : () => openView("overview")}>
            {showOverview ? "Back to App" : "Back to dashboard"}
          </button>
        </header>

        {!isAdminOnline && (
          <div className="admin-offline-notice" role="alert">
            <strong>Admin is offline.</strong>
            <span>Restore the connection, or change Chrome DevTools from Offline to No throttling.</span>
          </div>
        )}

        <section className="admin-login-panel">
          <input
            type="password"
            value={adminPin}
            onChange={(event) => setAdminPin(event.target.value)}
            placeholder="Admin PIN"
            onKeyDown={(event) => {
              if (event.key === "Enter") loadAll();
            }}
          />
          <button type="button" onClick={loadAll} disabled={loading || !isAdminOnline}>
            {!isAdminOnline
              ? "Offline"
              : loading
                ? "Loading..."
                : authenticated
                  ? "Refresh Data"
                  : "Open Dashboard"}
          </button>
        </section>

        {authenticated && showOverview && (
          <>
            <section className="admin-login-panel" aria-label="Sayup Engine">
              <div>
                <strong>Engine {dashboard.engineEnabled === undefined ? "status unavailable" : dashboard.engineEnabled ? "on" : "off"}</strong>
                {engineWarning && <p role="status">{engineWarning}</p>}
              </div>
              <button type="button" disabled={engineSaving || !isAdminOnline || dashboard.engineEnabled === undefined}
                onClick={() => updateEngine(!dashboard.engineEnabled)}>
                {engineSaving ? "Saving…" : dashboard.engineEnabled === false ? "Turn engine on" : "Turn engine off"}
              </button>
              {engineWarning && dashboard.engineEnabled === false && (
                <button type="button" disabled={engineSaving} onClick={() => updateEngine(false)}>Retry shutdown</button>
              )}
            </section>
            <section className="admin-stat-grid">
              <StatCard label="Access alerts" value={accessAlerts.length} accent="#0f766e"
                onClick={() => openView("access_alerts")}
                subtitle={<span role="status">{unreadAlerts ? `${unreadAlerts} new` : "Login and sign-up"}</span>} />
              <StatCard label="Total users" value={dashboard.totalUsers} accent="#27c3cf" onClick={() => openView("users")} />
              <StatCard label="Online now" value={dashboard.onlineNow} accent="#36b875" onClick={() => openView("online")} />
              <StatCard label="Joined this week" value={dashboard.joinedThisWeek} accent="#ff765a" onClick={() => openView("joined")} />
              <StatCard label="Countries" value={dashboard.countries} accent="#9468db" onClick={() => openView("countries")} />
              <StatCard label="Active users" value={dashboard.activeUsers} accent="#3b82f6" onClick={() => openView("active")} />
              <StatCard label="Expired users" value={dashboard.expiredUsers} accent="#ef4444" onClick={() => openView("expired")} />
              <StatCard label="Rooms" value={dashboard.totalRooms} accent="#f59e0b" onClick={() => openView("rooms")} />
              <StatCard label="Devices" value={dashboard.totalDevices} accent="#14b8a6" onClick={() => openView("devices")} />
              <StatCard label="Pending payments" value={dashboard.pendingPayments} accent="#8b5cf6" onClick={() => openView("payments")} />
              <StatCard label="Currency" value={currencySettings.currencyCode} accent="#b58a48" onClick={() => openView("currency")} />
              <StatCard label="Open support" value={dashboard.openSupport} accent="#ec4899" onClick={() => openView("support")} />
              <StatCard label="Closed tickets" value={dashboard.closedSupport || 0} accent="#64748b" onClick={() => openView("closed_support")} />
            </section>

            <section className="admin-overview-grid">
              <button className="admin-overview-card" type="button" onClick={() => openView("countries")}>
                <div className="admin-card-heading"><h2>Top countries</h2><span>{dashboard.totalUsers} located</span></div>
                {(dashboard.topCountries || []).length ? dashboard.topCountries.map((item) => (
                  <div className="admin-progress-row" key={item.country}>
                    <strong>{item.country || "Unknown"}</strong>
                    <span className="admin-progress-track"><span style={{ width: `${Math.max(8, item.percentage || 0)}%` }} /></span>
                    <em>{item.count}</em>
                  </div>
                )) : <EmptyState>No country data yet.</EmptyState>}
              </button>

              <button className="admin-overview-card" type="button" onClick={() => openView("devices")}>
                <div className="admin-card-heading"><h2>Devices</h2><span>Latest login</span></div>
                {(dashboard.deviceSummary || []).length ? dashboard.deviceSummary.map((item) => (
                  <div className="admin-progress-row" key={item.type}>
                    <strong>{item.type}</strong>
                    <span className="admin-progress-track"><span style={{ width: `${Math.max(8, item.percentage || 0)}%` }} /></span>
                    <em>{item.count}</em>
                  </div>
                )) : <EmptyState>No device data yet.</EmptyState>}
              </button>
            </section>

            <nav className="admin-quick-nav" aria-label="Admin sections">
              <button onClick={() => openView("access_alerts")}>Access alerts</button>
              <button onClick={() => openView("users")}>Users</button>
              <button onClick={() => openView("devices")}>Devices</button>
              <button onClick={() => openView("rooms")}>Rooms</button>
              <button onClick={() => openView("payments")}>Payments</button>
              <button onClick={() => openView("support")}>Open Support</button>
              <button onClick={() => openView("closed_support")}>Closed Tickets</button>
              <button onClick={() => openView("plans")}>Plans</button>
              <button onClick={() => openView("currency")}>Currency</button>
            </nav>
          </>
        )}

        {authenticated && !showOverview && (
            <section className="admin-detail-panel" aria-labelledby="admin-page-heading">
              {["users", "online", "joined", "active", "expired"].includes(activeView) && (
                <div className="admin-detail-heading">
                  <input aria-label="Search users" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, contact or Access Key" />
                </div>
              )}

              {activeView === "access_alerts" && (
                <div className="admin-record-list">
                  {accessAlerts.length ? accessAlerts.map((entry) => (
                    <article className="admin-user-card" key={entry.id}>
                      <div className="admin-user-card-top">
                        <div>
                          <h3>{entry.displayName}</h3>
                          <p>{entry.type === "signup" ? "Sign-up request" : "Login attempt"}</p>
                        </div>
                        <span className={`admin-status ${entry.type === "signup" ? "warning" : entry.allowed ? "success" : "danger"}`}>
                          {entry.type === "signup" ? "Submitted" : entry.allowed ? "Access granted" : "Access denied"}
                        </span>
                      </div>
                      <div className="admin-meta-grid">
                        <span>{formatDateTime(entry.createdAt, entry.timezone || "UTC")}</span>
                        <span>{entry.country || "Country unavailable"}</span>
                        {entry.type === "signup" ? (
                          <>
                            {entry.contact && <span style={{ overflowWrap: "anywhere" }}>{entry.contact}</span>}
                            {entry.planName && <span>{entry.planName}</span>}
                          </>
                        ) : entry.roomCode && <span>Room {entry.roomCode}</span>}
                      </div>
                    </article>
                  )) : <EmptyState>{dashboard.accessAlertsEnabled === false
                    ? "Set a custom Admin PIN to view access alerts."
                    : "No recent access alerts."}</EmptyState>}
                </div>
              )}

              {["users", "online", "joined", "active", "expired", "devices", "rooms"].includes(activeView) && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: 10,
                    marginBottom: 16,
                    padding: 14,
                    borderRadius: 14,
                    background: "#fff7ed",
                    border: "1px solid #fed7aa",
                  }}
                >
                  <input
                    type="password"
                    value={adminDeleteKey}
                    onChange={(event) => setAdminDeleteKey(event.target.value)}
                    placeholder="Admin Delete Key — required only for Delete All"
                    style={{ ...adminInputStyle, marginBottom: 0 }}
                  />
                  <span style={{ alignSelf: "center", color: "#9a3412", fontWeight: 800, fontSize: 12 }}>
                    Permanent actions
                  </span>
                </div>
              )}

              {["users", "online", "joined", "active", "expired"].includes(activeView) && (
                <div className="admin-record-list">
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllVisibleUsers}>
                      {userListForView.length > 0 && userListForView.every((user) => selectedUserIds.includes(user.id)) ? "Clear selection" : "Select all visible"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedUserIds.length} onClick={deleteSelectedUsers}>
                      Delete selected users ({selectedUserIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!users.length} onClick={deleteAllUsers}>
                      Delete all users ({users.length})
                    </button>
                  </div>
                  {userListForView.length ? userListForView.map((user) => {
                    const draft = userDrafts[user.id] || {};
                    return (
                      <article className="admin-user-card" key={user.id}>
                        <div className="admin-user-card-top">
                          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, marginRight: 12 }}>
                            <input type="checkbox" checked={selectedUserIds.includes(user.id)} onChange={() => toggleUserSelection(user.id)} />
                            Select
                          </label>
                          <div>
                            <h3>{user.username || "Unnamed user"}</h3>
                            <p>Access Key: <strong>{user.accessKey}</strong></p>
                          </div>
                          <span className={`admin-status ${user.subscriptionStatus === "expired" || user.status === "blocked" ? "danger" : "success"}`}>
                            {user.status === "blocked" ? "Blocked" : user.subscriptionStatus || "active"}
                          </span>
                        </div>

                        <div className="admin-edit-grid">
                          <label>Username<input className={inputClass} value={draft.username || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], username: e.target.value } }))} /></label>
                          <label>Contact<input className={inputClass} value={draft.contact || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], contact: e.target.value } }))} /></label>
                          <label>Access Key<input className={inputClass} value={draft.accessKey || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], accessKey: e.target.value } }))} /></label>
                          <label>Expiry<input className={inputClass} type="date" value={String(draft.subscriptionEnd || "").slice(0, 10)} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], subscriptionEnd: e.target.value } }))} /></label>
                          <label>Device limit<input className={inputClass} type="number" min="1" value={draft.deviceLimit || 2} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], deviceLimit: e.target.value } }))} /></label>
                          <label>Account status<select className={inputClass} value={draft.status || "active"} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], status: e.target.value } }))}><option value="active">Active</option><option value="blocked">Blocked</option></select></label>
                        </div>

                        <div className="admin-meta-grid">
                          <span>Joined: {formatDate(user.createdAt)}</span>
                          <span>Last login: {formatDateTime(user.lastLoginAt)}</span>
                          <span>Country: {user.country || "Unknown"}</span>
                          <span>Devices: {user.devicesUsed || 0}/{user.deviceLimit || 2}</span>
                          <span>Rooms: {user.roomsCount || 0}</span>
                          <span>{user.isOnline ? "Online now" : "Offline"}</span>
                        </div>

                        <div className="admin-actions">
                          <button onClick={() => saveUser(user.id)}>Save changes</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 30)}>+1 month</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 90)}>+3 months</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 365)}>+1 year</button>
                          <button className="danger-button" onClick={() => deleteOneUser(user.id, user.username)}>Delete user</button>
                        </div>
                      </article>
                    );
                  }) : <EmptyState>No matching users.</EmptyState>}
                </div>
              )}

              {activeView === "countries" && (
                <div className="admin-table-wrap"><table><thead><tr><th>Country</th><th>Users</th><th>Percentage</th></tr></thead><tbody>{(dashboard.topCountries || []).map((item) => <tr key={item.country}><td>{item.country || "Unknown"}</td><td>{item.count}</td><td>{item.percentage || 0}%</td></tr>)}</tbody></table></div>
              )}

              {activeView === "devices" && (
                <div>
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllDevices}>
                      {devices.length > 0 && devices.every((device) => selectedDeviceIds.includes(device.id)) ? "Clear selection" : "Select all devices"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedDeviceIds.length} onClick={deleteSelectedDevices}>
                      Delete selected ({selectedDeviceIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!devices.length} onClick={deleteAllDevices}>
                      Delete all devices ({devices.length})
                    </button>
                  </div>
                  <div className="admin-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th><input type="checkbox" checked={devices.length > 0 && devices.every((device) => selectedDeviceIds.includes(device.id))} onChange={toggleAllDevices} /></th>
                          <th>User</th><th>Access Key</th><th>Type</th><th>Device</th><th>Country</th><th>Last login</th><th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {devices.map((device) => (
                          <tr key={device.id}>
                            <td><input type="checkbox" checked={selectedDeviceIds.includes(device.id)} onChange={() => toggleDeviceSelection(device.id)} /></td>
                            <td>{device.username || "Unknown"}</td>
                            <td>{device.accessKey}</td>
                            <td>{device.deviceType || deviceType(device.deviceName)}</td>
                            <td>{device.deviceName || "Unknown"}</td>
                            <td>{device.country || "Unknown"}</td>
                            <td>{formatDateTime(device.lastLoginAt)}</td>
                            <td><button className="table-danger" onClick={() => removeDevice(device.id)}>Delete</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeView === "rooms" && (
                <div>
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllRooms}>
                      {rooms.length > 0 && rooms.every((room) => selectedRoomIds.includes(room.id)) ? "Clear selection" : "Select all rooms"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedRoomIds.length} onClick={deleteSelectedRooms}>
                      Delete selected ({selectedRoomIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!rooms.length} onClick={deleteAllRooms}>
                      Delete all rooms ({rooms.length})
                    </button>
                  </div>
                  <div className="admin-table-wrap">
                    <table>
                      <thead><tr><th><input type="checkbox" checked={rooms.length > 0 && rooms.every((room) => selectedRoomIds.includes(room.id))} onChange={toggleAllRooms} /></th><th>Room</th><th>Owner</th><th>Access Key</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
                      <tbody>{rooms.map((room) => (
                        <tr key={room.id}>
                          <td><input type="checkbox" checked={selectedRoomIds.includes(room.id)} onChange={() => toggleRoomSelection(room.id)} /></td>
                          <td>
                            <div className="admin-room-name">{room.roomName || room.roomId}</div>
                            <button
                              type="button"
                              className="room-calls-toggle"
                              role="switch"
                              aria-label={`Calls for room ${room.roomName || room.roomId}`}
                              aria-checked={room.callsEnabled !== false}
                              disabled={Boolean(savingRoomCalls[room.id])}
                              onClick={() => toggleRoomCalls(room)}
                            >
                              {savingRoomCalls[room.id] ? "Saving…" : room.callsEnabled === false ? "Calls off" : "Calls on"}
                            </button>
                          </td>
                          <td>{room.username || room.ownerName || "Unknown"}</td>
                          <td>{room.accessKey}</td>
                          <td>{room.status || "active"}</td>
                          <td>{formatDate(room.createdAt)}</td>
                          <td><button className="table-danger" onClick={() => deleteRoom(room.id)}>Delete</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeView === "payments" && (
                <div className="admin-record-list">{pendingPayments.length ? pendingPayments.map((payment) => <article className="admin-user-card" key={payment.id}><div className="admin-user-card-top"><div><h3>{payment.username}</h3><p>{payment.contact}</p></div><span className="admin-status warning">Pending</span></div><div className="admin-meta-grid"><span>Plan: {payment.planName}</span><span>Amount: {payment.currencyCode || currencySettings.currencyCode} {payment.amount}</span><span>UPI ref: {payment.upiReference}</span><span>Submitted: {formatDateTime(payment.createdAt)}</span></div><div className="admin-actions"><button onClick={() => approvePayment(payment.id)}>Approve & generate key</button><button className="danger-button" onClick={() => rejectPayment(payment.id)}>Reject</button></div></article>) : <EmptyState>No pending payments.</EmptyState>}</div>
              )}

              {["support", "closed_support"].includes(activeView) && (
                <div className="admin-record-list">
                  {(activeView === "closed_support" ? closedSupport : openSupport).length ?
                    (activeView === "closed_support" ? closedSupport : openSupport).map((ticket) => {
                      const isClosed = ["closed", "solved", "archived"].includes(ticket.status);
                      return (
                        <article className="admin-user-card" key={ticket.id}>
                          <div className="admin-user-card-top">
                            <div><h3>{ticket.issueType || "Support"}</h3><p>{ticket.username || ticket.guestName || "Guest"} · {ticket.accessKey || "Public"}</p></div>
                            <select className={inputClass} value={ticket.status || "open"} onChange={(e) => updateTicketStatus(ticket.id, e.target.value)}>
                              <option value="open">Open / Reopen</option>
                              <option value="in_progress">In progress</option>
                              <option value="waiting_for_user">Waiting for user</option>
                              <option value="solved">Solved</option>
                              <option value="closed">Closed</option>
                            </select>
                          </div>
                          <div className="admin-message-thread">{(ticket.messages || []).map((message) => <div className={message.senderType === "admin" ? "admin-message admin" : "admin-message"} key={message.id}><strong>{message.senderType === "admin" ? "Admin" : "User"}</strong><p>{message.message}</p><small>{formatDateTime(message.createdAt)}</small></div>)}</div>
                          {isClosed ? (
                            <div className="admin-empty">This ticket is closed. Reopen it to send a reply.</div>
                          ) : (
                            <>
                              <textarea className={inputClass} rows="3" value={replyDrafts[ticket.id] || ""} onChange={(e) => setReplyDrafts((current) => ({ ...current, [ticket.id]: e.target.value }))} placeholder="Reply to user" />
                              <div className="admin-actions"><button onClick={() => replySupport(ticket.id)}>Send reply</button></div>
                            </>
                          )}
                        </article>
                      );
                    }) : <EmptyState>{activeView === "closed_support" ? "No closed tickets." : "No open support tickets."}</EmptyState>}
                </div>
              )}

              {activeView === "plans" && (
                <div className="admin-record-list">{plans.map((plan) => { const draft = planDrafts[plan.id] || {}; return <article className="admin-user-card" key={plan.id}><h3>{plan.name}</h3><div className="admin-edit-grid"><label>Name<input className={inputClass} value={draft.name || ""} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], name: e.target.value } }))} /></label><label>Price<input className={inputClass} type="number" value={draft.price ?? 0} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], price: e.target.value } }))} /></label><label>Days<input className={inputClass} type="number" value={draft.days ?? 30} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], days: e.target.value } }))} /></label></div><div className="admin-actions"><button onClick={() => savePlan(plan.id)}>Save plan</button></div></article>; })}</div>
              )}

              {activeView === "currency" && (
                <div className="admin-record-list">
                  <article className="admin-user-card">
                    <div className="admin-user-card-top">
                      <div>
                        <h3>Currency settings</h3>
                        <p>Used for plans, subscription screens, and new payment requests.</p>
                      </div>
                      <span className="admin-status success">{currencySettings.currencyCode}</span>
                    </div>
                    <div className="admin-edit-grid">
                      <label>
                        Currency code
                        <input
                          className={inputClass}
                          value={currencySettings.currencyCode}
                          maxLength={3}
                          placeholder="AED"
                          onChange={(event) => setCurrencySettings((current) => ({
                            ...current,
                            currencyCode: event.target.value,
                          }))}
                        />
                      </label>
                      <label>
                        Currency name
                        <input
                          className={inputClass}
                          value={currencySettings.currencyName}
                          maxLength={60}
                          placeholder="UAE Dirham"
                          onChange={(event) => setCurrencySettings((current) => ({
                            ...current,
                            currencyName: event.target.value,
                          }))}
                        />
                      </label>
                    </div>
                    <div className="admin-meta-grid">
                      <span>Preview: {currencySettings.currencyCode || "AED"} 99</span>
                      <span>{currencySettings.currencyName || "Currency name"}</span>
                    </div>
                    <div className="admin-actions">
                      <button type="button" onClick={saveCurrencySettings}>Save currency</button>
                    </div>
                  </article>
                </div>
              )}
            </section>
        )}

        {!authenticated && (
          <div className="admin-locked-state">
            <div>🔐</div>
            <h2>Enter the Admin PIN</h2>
            <p>The dashboard will load users, devices, rooms, payments and support data.</p>
          </div>
        )}
      </main>
    </div>
  );
}

const ChatMessageActionsContext = createContext(null);

function CustomImage(props) {
  const { useMessageContext } = useContext(ChatRuntimeContext);
  const { normaliseMediaAttachment, openMediaPreview } = useContext(ChatMessageActionsContext);
  const { message } = useMessageContext();
    const attachment = {
      ...props,
      type: "image",
    };
    const media = normaliseMediaAttachment(attachment);
    if (!media) return null;

    return (
      <img
        src={media.url}
        alt={media.title || "attachment"}
        onClick={() => openMediaPreview([attachment], 0, message?.id)}
        style={{
          maxWidth: "100%",
          borderRadius: 12,
          cursor: "pointer",
          display: "block",
        }}
      />
    );
}

function CustomAttachment(props) {
  const { Attachment } = useContext(ChatRuntimeContext);
    return <Attachment {...props} Image={CustomImage} />;
}

function MyMessage(props) {
  const { SimpleReactionsList, useMessageContext, useMessageComposer, useChannelActionContext, useChannelStateContext } = useContext(ChatRuntimeContext);
  const { client, name, accessKey, renderMessageAttachments, toggleBookmark, bookmarkedIds, pendingDeleteIds, setMessageDeletePending, closeDeletedMedia } = useContext(ChatMessageActionsContext);
    const context = useMessageContext();
    const messageComposer = useMessageComposer();
    const { jumpToMessage: jumpToOriginalMessage, deleteMessage, updateMessage } = useChannelActionContext();
    const { channel, channelCapabilities, read: roomReadState = {} } = useChannelStateContext("MyMessage");
    const message = context?.message || props?.message;
    const contextGroupStyles = context?.groupStyles || props?.groupStyles || [];
    const [actionsOpen, setActionsOpen] = useState(false);
    const [showMoreReactions, setShowMoreReactions] = useState(false);
    const [actionMenuPosition, setActionMenuPosition] = useState(null);
    const messageBubbleRef = useRef(null);
    const longPressTimerRef = useRef(0);
    const longPressTriggeredRef = useRef(false);
    const longPressStartRef = useRef(null);
    const swipeStartRef = useRef(null);

    useEffect(() => {
      if (!actionsOpen) return undefined;

      const closeOnEscape = (event) => {
        if (event.key === "Escape") setActionsOpen(false);
      };

      document.addEventListener("keydown", closeOnEscape);
      return () => document.removeEventListener("keydown", closeOnEscape);
    }, [actionsOpen]);

    useEffect(
      () => () => window.clearTimeout(longPressTimerRef.current),
      []
    );

    if (isMessageHidden(message, pendingDeleteIds)) return null;

    if (message.type === "system") {
      return (
        <div
          data-message-id={message.id}
          className="private-room-system-message"
          style={{
            margin: "12px auto",
            width: "fit-content",
            maxWidth: "90%",
            padding: "6px 13px",
            borderRadius: 999,
            background: "rgba(255,255,255,0.9)",
            border: "1px solid rgba(15,23,42,0.06)",
            color: "#64748b",
            fontSize: 12,
            fontWeight: 700,
            textAlign: "center",
            boxShadow: "0 2px 8px rgba(15,23,42,0.05)",
          }}
        >
          {message.text || "System message"}
        </div>
      );
    }

    const isMine = message.user?.id === client?.userID;
    const senderName =
      message.user?.name ||
      message.user?.id ||
      (isMine ? name || "You" : "User");
    const senderInitial =
      String(senderName).trim().slice(0, 1).toUpperCase() || "U";
    const senderImage = message.user?.image;
    const sentAt = message.created_at || message.updated_at;
    const messageCreatedAt = new Date(message.created_at || message.updated_at || 0).getTime();
    const streamReaders = Array.isArray(context?.readBy)
      ? context.readBy
      : Array.isArray(props?.readBy)
        ? props.readBy
        : [];
    const readEntries = Object.entries(roomReadState);
    const hasBeenSeen =
      isMine &&
      (streamReaders.some((reader) => reader?.id !== client?.userID) ||
        readEntries.some(([userId, readState]) => {
          if (!userId || userId === client?.userID) return false;
          const lastRead = new Date(readState?.last_read || 0).getTime();
          return Number.isFinite(lastRead) && lastRead >= messageCreatedAt;
        }));
    // WhatsApp-style status: sending → single gray, delivered → double gray, read → double blue
    const messageStatus = String(message.status || "").toLowerCase();
    const isSending =
      isMine &&
      (messageStatus === "sending" ||
        messageStatus === "pending" ||
        message.sayup_queued === true);
    const isFailed = isMine && (messageStatus === "failed" || messageStatus === "error");
    const deliveryStatus = isFailed
      ? "is-failed"
      : isSending
        ? "is-sending"
        : hasBeenSeen
          ? "is-seen"
          : "is-delivered";

    const rawGroupStyle = Array.isArray(contextGroupStyles)
      ? contextGroupStyles[0]
      : contextGroupStyles;
    const groupStyle = ["top", "middle", "bottom", "single"].includes(
      rawGroupStyle
    )
      ? rawGroupStyle
      : "single";

    const beginsGroup = groupStyle === "top" || groupStyle === "single";
    const endsGroup = groupStyle === "bottom" || groupStyle === "single";
    const isMiddle = groupStyle === "middle";
    const hasAttachments =
      Array.isArray(message.attachments) && message.attachments.length > 0;
    const allowedActions = context?.getMessageActions?.() || [];
    const canUseAction = (action) => allowedActions.includes(action);
    const customReactions = Object.keys(message.reaction_groups || {}).flatMap((type) => {
      if (!type.startsWith("emoji_")) return [];
      const emoji = getReactionEmoji(type);
      return emoji ? [streamReactionOption(type, emoji, emoji)] : [];
    });
    const clearLongPress = () => {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = 0;
      longPressStartRef.current = null;
    };

    const openActions = () => {
      clearLongPress();
      const bubbleRect = messageBubbleRef.current?.getBoundingClientRect();
      setActionMenuPosition(bubbleRect && {
        left: isMine ? bubbleRect.right : bubbleRect.left,
        top: bubbleRect.top - 62,
      });
      longPressTriggeredRef.current = true;
      setShowMoreReactions(false);
      setActionsOpen(true);
      window.navigator.vibrate?.(15);
    };

    const startLongPress = (event) => {
      if (event.pointerType === "mouse" || event.pointerType === "touch") return;
      clearLongPress();
      longPressTriggeredRef.current = false;
      longPressStartRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
      longPressTimerRef.current = window.setTimeout(openActions, 450);
    };

    const trackLongPressMovement = (event) => {
      const start = longPressStartRef.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (moved > 14) clearLongPress();
    };

    const startTouchLongPress = (event) => {
      const touch = event.touches?.[0];
      if (!touch) return;
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
      clearLongPress();
      longPressTriggeredRef.current = false;
      longPressStartRef.current = {
        pointerId: "touch",
        x: touch.clientX,
        y: touch.clientY,
      };
      longPressTimerRef.current = window.setTimeout(openActions, 420);
    };

    const trackTouchLongPressMovement = (event) => {
      const start = longPressStartRef.current;
      const touch = event.touches?.[0];
      if (!start || start.pointerId !== "touch" || !touch) return;
      const moved = Math.hypot(touch.clientX - start.x, touch.clientY - start.y);
      if (moved > 14) clearLongPress();
    };

    const finishTouchGesture = (event) => {
      const start = swipeStartRef.current;
      const touch = event.changedTouches?.[0];
      clearLongPress();
      swipeStartRef.current = null;
      if (!start || !touch || longPressTriggeredRef.current) return;
      const horizontal = touch.clientX - start.x;
      const vertical = Math.abs(touch.clientY - start.y);
      const replyDistance = isMine ? -58 : 58;
      if ((isMine ? horizontal <= replyDistance : horizontal >= replyDistance) && vertical < 48) {
        quoteMessage();
        window.navigator.vibrate?.(10);
      }
    };

    const quoteMessage = () => {
      messageComposer.setQuotedMessage(message);
      setActionsOpen(false);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const textarea = document.querySelector(
            ".private-room-chat-shell .str-chat__textarea__textarea"
          );
          if (!textarea) return;
          try {
            textarea.focus({ preventScroll: true });
          } catch {
            textarea.focus();
          }
        });
      });
    };

    const addReaction = async (reactionType, event) => {
      setActionsOpen(false);
      if (!channel || !channelCapabilities?.["send-reaction"]) return;
      const userId = client?.userID;
      const alreadyReacted = message.own_reactions?.some((reaction) =>
        reaction.type === reactionType && (reaction.user?.id || reaction.user_id) === userId
      );
      if (!alreadyReacted) showLocalReaction(channel, message.id, userId, reactionType);

      try {
        if (context?.handleReaction) {
          await context.handleReaction(reactionType, event);
        } else if (alreadyReacted) {
          await channel.deleteReaction(message.id, reactionType);
        } else {
          await channel.sendReaction(message.id, { type: reactionType });
        }
      } catch (error) {
        console.error("Could not update reaction", error);
      }
    };

    const deleteSelectedMessage = async (event) => {
      event.preventDefault();
      if (!window.confirm("Delete this message?")) return;
      setActionsOpen(false);
      try {
        await deleteMessageImmediately(message, {
          setPending: setMessageDeletePending, deleteMessage,
          updateMessage: deleted => {
            updateMessage(deleted);
            closeDeletedMedia(message.id);
          },
        });
      } catch {
        window.alert("Couldn't delete the message. Please try again.");
      }
    };

    const copySelectedMessage = async () => {
      const copyText =
        message.text ||
        (message.attachments?.length ? "Attachment" : "Message");

      try {
        await navigator.clipboard.writeText(copyText);
      } catch {
        const copyArea = document.createElement("textarea");
        copyArea.value = copyText;
        copyArea.style.position = "fixed";
        copyArea.style.opacity = "0";
        document.body.appendChild(copyArea);
        copyArea.select();
        document.execCommand("copy");
        copyArea.remove();
      }
      setActionsOpen(false);
    };

    const editSelectedMessage = async () => {
      setActionsOpen(false);
      const nextText = window.prompt("Edit message", message.text || "");
      if (nextText === null || nextText.trim() === (message.text || "").trim()) return;
      if (!nextText.trim() && !message.attachments?.length) return;
      try {
        await client?.updateMessage({ id: message.id, text: nextText.trim() });
      } catch (error) {
        console.error("Could not edit message", error);
        alert("This message could not be edited.");
      }
    };

    const forwardSelectedMessage = async () => {
      setActionsOpen(false);
      const destination = window.prompt("Forward to room number");
      if (!destination?.trim() || !client) return;
      try {
        const destinationId = createPrivateRoomId(accessKey, destination.trim());
        const destinationChannel = client.channel("messaging", destinationId, {
          name: `Room ${destination.trim()}`,
          accessKey,
          roomCode: destination.trim(),
        });
        await destinationChannel.watch();
        await destinationChannel.sendMessage({
          text: message.text || "Forwarded attachment",
          attachments: message.attachments || [],
          sayup_forwarded: true,
        });
        alert(`Forwarded to Room ${destination.trim()}`);
      } catch (error) {
        console.error("Could not forward message", error);
        alert("This message could not be forwarded to that room.");
      }
    };

    const receivedRadius =
      groupStyle === "single"
        ? "7px 18px 18px 18px"
        : groupStyle === "top"
          ? "7px 18px 18px 7px"
          : groupStyle === "middle"
            ? "7px 18px 18px 7px"
            : "7px 18px 18px 18px";

    const sentRadius =
      groupStyle === "single"
        ? "18px 7px 18px 18px"
        : groupStyle === "top"
          ? "18px 7px 7px 18px"
          : groupStyle === "middle"
            ? "18px 7px 7px 18px"
            : "18px 7px 18px 18px";

    const messageGestureProps = {
      ref: messageBubbleRef,
      className: `private-room-message-bubble ${isMine ? "is-own" : "is-other"}`,
      onPointerDown: startLongPress,
      onPointerUp: clearLongPress,
      onPointerCancel: clearLongPress,
      onPointerMove: trackLongPressMovement,
      onTouchStart: startTouchLongPress,
      onTouchMove: trackTouchLongPressMovement,
      onTouchEnd: finishTouchGesture,
      onTouchCancel: clearLongPress,
      onDragStart: (event) => event.preventDefault(),
      onSelect: (event) => {
        event.preventDefault();
        window.getSelection?.()?.removeAllRanges();
      },
      onContextMenu: (event) => {
        event.preventDefault();
        openActions();
        longPressTriggeredRef.current = false;
      },
      onClickCapture: (event) => {
        if (!longPressTriggeredRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        longPressTriggeredRef.current = false;
      },
      "aria-label": "Message. Hold for reply, reactions, and more options.",
    };

    return (
      <>
      <div
        data-message-id={message.id}
        style={{
          display: "flex",
          justifyContent: isMine ? "flex-end" : "flex-start",
          width: "100%",
          padding: beginsGroup ? "10px 10px 1px" : "1px 10px",
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "flex-end",
            justifyContent: isMine ? "flex-end" : "flex-start",
            gap: 8,
            width: "fit-content",
            maxWidth: isMobile ? "92%" : "76%",
          }}
        >
          {!isMine && (
            <div
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                flexShrink: 0,
                visibility: endsGroup ? "visible" : "hidden",
              }}
            >
              {senderImage ? (
                <img
                  src={senderImage}
                  alt={senderName}
                  title={senderName}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: "50%",
                    objectFit: "cover",
                    display: "block",
                    boxShadow: "0 4px 12px rgba(5,150,105,0.20)",
                  }}
                />
              ) : (
                <div
                  title={senderName}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: "50%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background:
                      "linear-gradient(180deg, #10b981 0%, #059669 100%)",
                    color: "#fff",
                    fontSize: 14,
                    fontWeight: 900,
                    boxShadow: "0 4px 12px rgba(5,150,105,0.22)",
                  }}
                >
                  {senderInitial}
                </div>
              )}
            </div>
          )}

          <div
            style={{
              minWidth: 0,
              maxWidth: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: isMine ? "flex-end" : "flex-start",
            }}
          >
            {!isMine && beginsGroup && (
              <div
                className="private-room-message-sender"
                style={{
                  margin: "0 0 5px 9px",
                  color: "#07866f",
                  fontSize: 13,
                  lineHeight: 1.2,
                  fontWeight: 900,
                  maxWidth: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {senderName}
              </div>
            )}

            <div
              {...messageGestureProps}
              style={{
                width: "fit-content",
                minWidth: isMine ? 86 : 68,
                maxWidth: "100%",
                position: "relative",
                padding: hasAttachments
                  ? "7px 7px 22px"
                  : "8px 12px 21px",
                borderRadius: isMine ? sentRadius : receivedRadius,
                background: isMine ? "#d9fdd3" : "#ffffff",
                border: "1px solid rgba(15,23,42,0.06)",
                boxShadow: "0 2px 8px rgba(15,23,42,0.10)",
                color: "#111827",
                boxSizing: "border-box",
              }}
            >
              {!isMessageHidden(message.quoted_message, pendingDeleteIds) && (
                <div
                  className="private-room-message-quote"
                  role="button"
                  tabIndex={0}
                  title="Go to original message"
                  aria-label="Go to original message"
                  onClick={(event) => {
                    event.stopPropagation();
                    jumpToOriginalMessage?.(message.quoted_message.id, 25, 1800);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    jumpToOriginalMessage?.(message.quoted_message.id, 25, 1800);
                  }}
                  style={{
                    marginBottom: 7,
                    padding: "7px 9px",
                    borderLeft: "3px solid #10b981",
                    borderRadius: 8,
                    background: isMine
                      ? "rgba(255,255,255,0.46)"
                      : "#f1f5f9",
                    color: "#475569",
                    fontSize: 12,
                  }}
                >
                  <div style={{ fontWeight: 900, marginBottom: 2 }}>
                    {message.quoted_message.user?.name || "Message"}
                  </div>
                  <div>
                    {message.quoted_message.text ||
                      (message.quoted_message.attachments?.length
                        ? "Attachment"
                        : "Message")}
            </div>

            </div>
              )}

              {message.text && (
                <div
                  className="private-room-message-text"
                  style={{
                    fontSize: isMobile ? 14 : 15,
                    lineHeight: 1.4,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {message.text}
                </div>
              )}

              {hasAttachments && (
                <div style={{ marginTop: message.text ? 7 : 0 }}>
                  {renderMessageAttachments(message.attachments, message.id)}
                </div>
              )}

              <div
                className="private-room-message-meta"
                style={{
                  position: "absolute",
                  right: 7,
                  bottom: 4,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: 2,
                  fontSize: 10,
                  lineHeight: 1,
                  color: "#667781",
                  whiteSpace: "nowrap",
                }}
              >
                <span>{sentAt ? formatTime(sentAt) : ""}</span>
                {isMine && (
                  <span
                    className={`private-room-message-status ${deliveryStatus}`}
                    aria-label={
                      deliveryStatus === "is-seen"
                        ? "Read"
                        : deliveryStatus === "is-sending"
                          ? "Sending"
                          : deliveryStatus === "is-failed"
                            ? "Failed"
                            : "Delivered"
                    }
                    title={
                      deliveryStatus === "is-seen"
                        ? "Read"
                        : deliveryStatus === "is-sending"
                          ? "Sending"
                          : deliveryStatus === "is-failed"
                            ? "Failed to send"
                            : "Delivered"
                    }
                  >
                    {deliveryStatus === "is-sending" || deliveryStatus === "is-failed" ? (
                      <Check className="private-room-check is-single" aria-hidden="true" />
                    ) : (
                      <>
                        <Check className="private-room-check is-first" aria-hidden="true" />
                        <Check className="private-room-check is-second" aria-hidden="true" />
                      </>
                    )}
                  </span>
                )}
              </div>
            </div>

            <div className="private-room-live-reactions">
              <SimpleReactionsList
                handleReaction={addReaction}
                reactionOptions={customReactions.length ? [...streamReactionOptions, ...customReactions] : streamReactionOptions}
              />
            </div>

            {endsGroup && !isMiddle && (
              <div style={{ height: 2 }} aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
      {actionsOpen &&
        createPortal(
          <div
            className="private-room-message-actions-backdrop"
            role="presentation"
            onPointerDown={() => setActionsOpen(false)}
          >
            <div
              className="private-room-message-actions-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="Message options"
              onPointerDown={(event) => event.stopPropagation()}
              style={{
                "--message-menu-anchor-x": actionMenuPosition ? `${actionMenuPosition.left}px` : undefined,
                "--message-menu-anchor-y": actionMenuPosition ? `${actionMenuPosition.top}px` : undefined,
                "--message-menu-anchor-offset": isMine && actionMenuPosition ? "var(--message-menu-width)" : "0px",
              }}
            >
              <div className="private-room-reaction-picker" aria-label="React to message">
                {quickChatReactions.map((reaction) => (
                  <button
                    type="button"
                    key={reaction.type}
                    onClick={(event) => addReaction(reaction.type, event)}
                    aria-label={reaction.label}
                  >
                    {reaction.emoji}
                  </button>
                ))}
                <button
                  type="button"
                  className="sayup-more-reactions"
                  aria-label="More emoji reactions"
                  aria-expanded={showMoreReactions}
                  onClick={() => setShowMoreReactions((open) => !open)}
                >
                  <Plus size={21} aria-hidden="true" />
                </button>
              </div>

              {showMoreReactions ? (
                <div className="sayup-full-reaction-picker">
                  <Suspense fallback={<p role="status">Loading emoji…</p>}>
                    <FullReactionPicker onReact={addReaction} />
                  </Suspense>
                </div>
              ) : (
                <div className="private-room-message-action-list">
                  <button type="button" onClick={quoteMessage}>
                    <span><Reply size={19} /></span>
                    Reply
                  </button>

                  <button type="button" onClick={copySelectedMessage}>
                    <span><Copy size={19} /></span>
                    Copy
                  </button>

                  <button type="button" onClick={() => { toggleBookmark(message.id); setActionsOpen(false); }}>
                    <span>★</span>
                    {bookmarkedIds.includes(message.id) ? "Remove from saved" : "Save message"}
                  </button>

                  <button type="button" onClick={forwardSelectedMessage}>
                    <span>➜</span>
                    Forward
                  </button>

                  {isMine && canUseAction("edit") && (
                    <button type="button" onClick={editSelectedMessage}>
                      <span>✎</span>
                      Edit message
                    </button>
                  )}

                  {canUseAction("pin") && (
                    <button
                      type="button"
                      onClick={(event) => {
                        setActionsOpen(false);
                        context?.handlePin?.(event);
                      }}
                    >
                      <span><Pin size={19} /></span>
                      {message.pinned ? "Unpin" : "Pin message"}
                    </button>
                  )}

                  {canUseAction("markUnread") && (
                    <button
                      type="button"
                      onClick={(event) => {
                        setActionsOpen(false);
                        context?.handleMarkUnread?.(event);
                      }}
                    >
                      <span><CircleDot size={19} /></span>
                      Mark as unread
                    </button>
                  )}

                  {isMine && canUseAction("delete") && (
                    <button
                      type="button"
                      className="is-destructive"
                      onClick={deleteSelectedMessage}
                    >
                      <span><Trash2 size={19} /></span>
                      Delete message
                    </button>
                  )}
                </div>
              )}

            </div>
          </div>,
          document.body
        )}
      </>
    );
  }

export default function App() {
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);

useEffect(() => {
  const handleResize = () => {
    setIsMobile(window.innerWidth <= 768);
  };

  window.addEventListener("resize", handleResize);

  return () => {
    window.removeEventListener("resize", handleResize);
  };
}, []);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const updateViewportWidth = () => setViewportWidth(window.innerWidth);
    updateViewportWidth();
    window.addEventListener("resize", updateViewportWidth);

    return () => window.removeEventListener("resize", updateViewportWidth);
  }, []);

  const [client, setClient] = useState(null);
  const [chatRuntime, setChatRuntime] = useState(null);
  const [channel, setChannel] = useState(null);
  const [name, setName] = useState("");
  const [room, setRoom] = useState("");
  const [joining, setJoining] = useState(false);
  const [mediaPreview, setMediaPreview] = useState(null);
  const [mediaDownloads, setMediaDownloads] = useState({});
  const [callFullScreen, setCallFullScreen] = useState(false);
  const [accessKey, setAccessKey] = useState("");
  const [authMode, setAuthMode] = useState("login");
  const [loggedUser, setLoggedUser] = useState(null);
  const [plans, setPlans] = useState(() => {
    const savedPlans = readLocalJson("sayup_public_plans", []);
    return Array.isArray(savedPlans) ? savedPlans : [];
  });
  const plansRefreshInFlightRef = useRef(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportMode, setSupportMode] = useState("public");
  const [supportSending, setSupportSending] = useState(false);
  const [supportTickets, setSupportTickets] = useState([]);
const [supportLoading, setSupportLoading] = useState(false);
  const [supportReplyText, setSupportReplyText] = useState("");
  const [clearingChat, setClearingChat] = useState(false);
  const [v2Open, setV2Open] = useState(false);
  const [v2InitialTab, setV2InitialTab] = useState("search");
  const [bookmarkedIds, setBookmarkedIds] = useState([]);
  const [pendingDeleteIds, setPendingDeleteIds] = useState(() => new Set());
  const setMessageDeletePending = (messageId, pending) => {
    setPendingDeleteIds(current => {
      const next = new Set(current);
      if (pending) next.add(messageId);
      else next.delete(messageId);
      return next;
    });
  };

  const closeDeletedMedia = useCallback((messageId) => {
    if (!messageId) return;
    setMediaPreview(current => current?.messageId === messageId ? null : current);
  }, []);

  useEffect(() => {
    if (!channel) return undefined;
    const subscription = channel.on("message.deleted", ({ message }) => closeDeletedMedia(message?.id));
    return () => subscription.unsubscribe();
  }, [channel, closeDeletedMedia]);

  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [uiTheme, setUiTheme] = useState(() => {
    const saved = localStorage.getItem("sayup_ui_theme");
    return SAYUP_UI_THEMES.some((theme) => theme.id === saved)
      ? saved
      : "champagne";
  });

  useEffect(() => {
    document.documentElement.dataset.sayupPalette = uiTheme;
    document.documentElement.dataset.sayupTheme = uiTheme === "midnight" ? "dark" : "light";
    localStorage.setItem("sayup_ui_theme", uiTheme);
  }, [uiTheme]);

  useEffect(() => {
    let hideTimer = 0;
    const markOnline = () => {
      window.clearTimeout(hideTimer);
      setIsOnline(true);
    };
    const markOfflineSoon = () => {
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setIsOnline(false), 8000);
    };
    window.addEventListener("online", markOnline);
    window.addEventListener("offline", markOfflineSoon);
    return () => {
      window.clearTimeout(hideTimer);
      window.removeEventListener("online", markOnline);
      window.removeEventListener("offline", markOfflineSoon);
    };
  }, []);

  useEffect(() => {
    if (!client) return undefined;
    const sub = client.on("connection.changed", (event) => {
      if (event.online) setIsOnline(true);
    });
    return () => sub.unsubscribe();
  }, [client]);

  useEffect(() => {
    if (!channel) return undefined;
    const onMessage = (event) => {
      if (event.message?.user?.id === client?.userID) return;
      const unread = Math.max(1, Number(channel.countUnread?.() || 1));
      navigator.setAppBadge?.(unread).catch?.(() => {});
      if (document.hidden && window.Notification?.permission === "granted") {
        new window.Notification(event.message?.user?.name || `Room ${room}`, {
          body: event.message?.text || "Sent a private attachment",
          icon: "/pwa-192x192.png",
          tag: channel.cid,
        });
      }
    };
    const clearBadge = () => {
      if (!document.hidden) navigator.clearAppBadge?.().catch?.(() => {});
    };
    channel.on("message.new", onMessage);
    document.addEventListener("visibilitychange", clearBadge);
    return () => {
      channel.off("message.new", onMessage);
      document.removeEventListener("visibilitychange", clearBadge);
    };
  }, [channel, client?.userID, room]);

  useEffect(() => {
    if (!channel?.cid) {
      setBookmarkedIds([]);
      return;
    }
    try {
      const saved = JSON.parse(localStorage.getItem(`sayup_bookmarks_${channel.cid}`));
      setBookmarkedIds(Array.isArray(saved) ? saved : []);
    } catch {
      setBookmarkedIds([]);
    }
  }, [channel?.cid]);

  const toggleBookmark = (messageId) => {
    setBookmarkedIds((current) => {
      const next = current.includes(messageId)
        ? current.filter((id) => id !== messageId)
        : [...current, messageId];
      if (channel?.cid) localStorage.setItem(`sayup_bookmarks_${channel.cid}`, JSON.stringify(next));
      return next;
    });
  };

  const openRoomTools = (tab = "search") => {
    setV2InitialTab(tab);
    setV2Open(true);
  };

  const jumpToMessage = (messageId) => {
    setV2Open(false);
    requestAnimationFrame(() => {
      const safeId = window.CSS?.escape ? window.CSS.escape(messageId) : messageId.replace(/["\\]/g, "\\$&");
      const element = document.querySelector(`[data-message-id="${safeId}"]`);
      element?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      element?.classList?.add("sayup-message-highlight");
      window.setTimeout(() => element?.classList?.remove("sayup-message-highlight"), 1700);
    });
  };

  useEffect(() => {
    document.documentElement.classList.toggle(
      "private-room-chat-active",
      Boolean(channel)
    );
    document.body.classList.toggle(
      "private-room-chat-active",
      Boolean(channel)
    );

    return () => {
      document.documentElement.classList.remove("private-room-chat-active");
      document.body.classList.remove("private-room-chat-active");
    };
  }, [channel]);

  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [subscribePlan, setSubscribePlan] = useState(null);
  const [subscribeName, setSubscribeName] = useState("");
  const [subscribeContact, setSubscribeContact] = useState("");
  const [generatedAccessKey, setGeneratedAccessKey] = useState("");
  const [subscribeUpiReference, setSubscribeUpiReference] = useState("");
  const [paymentRequestStatus, setPaymentRequestStatus] = useState(null);
  const [paymentSettings, setPaymentSettings] = useState(() => ({
    ...DEFAULT_PAYMENT_SETTINGS,
    ...readLocalJson("sayup_payment_settings", {}),
  }));
  const paymentSettingsRefreshInFlightRef = useRef(false);

  const [adminPin, setAdminPin] = useState("");
  const [adminAccessKeySearch, setAdminAccessKeySearch] = useState("");
  const [adminSupportResults, setAdminSupportResults] = useState([]);
  const [adminReplyDrafts, setAdminReplyDrafts] = useState({});
  const [adminUsers, setAdminUsers] = useState([]);
  const [adminRooms, setAdminRooms] = useState([]);
  const [adminPayments, setAdminPayments] = useState([]);
  const [adminPaymentSearch, setAdminPaymentSearch] = useState("");
  const [adminPaymentComments, setAdminPaymentComments] = useState({});
  const [adminRoomsAccessKey, setAdminRoomsAccessKey] = useState("");
  const [adminDeleteKey, setAdminDeleteKey] = useState("");
  const [adminLoading, setAdminLoading] = useState(false);

  const [newUserName, setNewUserName] = useState("");
  const [newUserAccessKey, setNewUserAccessKey] = useState("");
  const [newUserContact, setNewUserContact] = useState("");
  const [newUserEndDate, setNewUserEndDate] = useState("2026-12-31");
  const [newUserDeviceLimit, setNewUserDeviceLimit] = useState(2);

  const [planDrafts, setPlanDrafts] = useState({});
  const [userEditDrafts, setUserEditDrafts] = useState({});
  const [supportForm, setSupportForm] = useState({

    name: "",
    contact: "",
    accessKey: "",
    issueType: "I want to buy a subscription",
    message: "",
  });

  const audioRecordingConfig = {};

  useEffect(() => {
  return () => {
    if (client) client.disconnectUser();
  };
}, [client]);

useEffect(() => {
  if (!loggedUser?.accessKey) return undefined;

  const sendActivity = async () => {
    try {
      const location = await getClientLocationInfo();
      await fetch(`${API_BASE}/api/activity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accessKey: loggedUser.accessKey,
          deviceId: getDeviceId(),
          ...getClientDeviceInfo(),
          ...location,
        }),
      });
    } catch {
      // Activity reporting must never interrupt the chat experience.
    }
  };

  sendActivity();
  const id = setInterval(sendActivity, 60000);
  return () => clearInterval(id);
}, [loggedUser]);

useEffect(() => {
  let cancelled = false;

  const refreshPaymentSettings = async () => {
    if (!navigator.onLine) return;
    if (paymentSettingsRefreshInFlightRef.current) return;
    paymentSettingsRefreshInFlightRef.current = true;

    try {
      const res = await apiFetch(
        `${API_BASE}/api/payment-settings`,
        {},
        { retries: 1, timeoutMs: 30000 },
      );
      if (!res.ok) throw new Error("Payment settings are temporarily unavailable");
      const data = await res.json();
      const nextSettings = {
        upiId: data.upiId || DEFAULT_PAYMENT_SETTINGS.upiId,
        upiName: data.upiName || DEFAULT_PAYMENT_SETTINGS.upiName,
        currencyCode: data.currencyCode || DEFAULT_PAYMENT_SETTINGS.currencyCode,
        currencyName: data.currencyName || DEFAULT_PAYMENT_SETTINGS.currencyName,
      };
      localStorage.setItem("sayup_payment_settings", JSON.stringify(nextSettings));
      if (!cancelled) setPaymentSettings(nextSettings);
    } catch {
      // Keep the last successful settings while Render wakes up.
    } finally {
      paymentSettingsRefreshInFlightRef.current = false;
    }
  };

  refreshPaymentSettings();
  const refreshId = window.setInterval(refreshPaymentSettings, 10000);
  const refreshWhenVisible = () => {
    if (!document.hidden) refreshPaymentSettings();
  };
  document.addEventListener("visibilitychange", refreshWhenVisible);
  window.addEventListener("online", refreshPaymentSettings);

  return () => {
    cancelled = true;
    window.clearInterval(refreshId);
    document.removeEventListener("visibilitychange", refreshWhenVisible);
    window.removeEventListener("online", refreshPaymentSettings);
  };
}, []);

useEffect(() => {
  let cancelled = false;

  const refreshPlans = async () => {
    if (!navigator.onLine) return;
    if (plansRefreshInFlightRef.current) return;
    plansRefreshInFlightRef.current = true;

    try {
      const res = await apiFetch(
        `${API_BASE}/api/plans`,
        {},
        { retries: 1, timeoutMs: 30000 },
      );
      if (!res.ok) throw new Error("Plans are temporarily unavailable");
      const data = await res.json();
      const nextPlans = Array.isArray(data) ? data : [];
      localStorage.setItem("sayup_public_plans", JSON.stringify(nextPlans));

      if (!cancelled) {
        setPlans(nextPlans);
        setPlanDrafts(
          nextPlans.reduce((acc, plan) => {
            acc[plan.id] = {
              name: plan.name || "",
              price: plan.price ?? 0,
              days: plan.days ?? 30,
            };
            return acc;
          }, {})
        );
      }
    } catch {
      // Preserve cached plans instead of blanking Sign Up during a cold start.
    } finally {
      plansRefreshInFlightRef.current = false;
    }
  };

    refreshPlans();
    const refreshId = window.setInterval(refreshPlans, 10000);
    const refreshWhenVisible = () => {
      if (!document.hidden) refreshPlans();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("online", refreshPlans);

    return () => {
      cancelled = true;
      window.clearInterval(refreshId);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("online", refreshPlans);
    };
  }, []);

  const privateRoomId = createPrivateRoomId(accessKey, room);

  function updateSupportForm(nextValues) {
    setSupportForm((current) => ({
      ...current,
      ...nextValues,
    }));
  }

  function openPublicSupport(issueType = "I want to buy a subscription") {
  setSupportMode("public");

  setSupportForm({
    name: name || "",
    contact: "",
    accessKey: "",
    issueType,
    message: "",
  });

  setSupportTickets([]);
  setSupportReplyText("");
  setSupportOpen(true);
}

  function openRoomSupport() {
  const key = String(accessKey || "").trim();

  setSupportMode(key ? "room" : "public");

  setSupportForm((current) => ({
    ...current,
    name: name || current.name || "Guest",
    contact: current.contact || "",
    accessKey: key,
    issueType: "Room issue",
    message: "",
  }));

  setSupportOpen(true);

  if (key) {
    loadSupportTickets(key);
  }
}
  async function loadSupportTickets(currentAccessKey = accessKey) {
  const key = String(currentAccessKey || "").trim();

  if (!key) {
    setSupportTickets([]);
    return;
  }

  try {
    setSupportLoading(true);

    const res = await fetch(
      `${API_BASE}/api/support/${encodeURIComponent(key)}`
    );

    const data = await res.json().catch(() => []);

    if (!res.ok) {
      throw new Error(data.error || "Failed to load support messages");
    }

    setSupportTickets(Array.isArray(data) ? data : []);
  } catch (err) {
    console.error("loadSupportTickets error", err);
  } finally {
    setSupportLoading(false);
  }
}

async function sendSupportMessage() {
  const key = String(accessKey || supportForm.accessKey || "").trim();
  const message = String(supportForm.message || "").trim();

  if (!key) {
    alert("Please enter your Access Key first.");
    return;
  }

  if (!message) {
    alert("Please type your support message.");
    return;
  }

  try {
    setSupportSending(true);

    const res = await apiFetch(`${API_BASE}/api/support`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accessKey: key,
        username: name || supportForm.name || "Guest",
        contact: supportForm.contact || "",
        roomName: room || "",
        roomId: room || "",
        issueType: supportForm.issueType || "Support",
        message,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || "Failed to send support message");
    }

    setSupportForm((current) => ({
      ...current,
      accessKey: key,
      message: "",
    }));

    await loadSupportTickets(key);
  } catch (err) {
    alert(err.message || "Failed to send support message");
  } finally {
    setSupportSending(false);
  }
}

async function replyToSupportTicket(ticketId) {
  const key = String(accessKey || supportForm.accessKey || "").trim();
  const message = String(supportReplyText || "").trim();

  if (!key) {
    alert("Access Key is required.");
    return;
  }

  if (!message) {
    alert("Please type your reply.");
    return;
  }

  try {
    setSupportSending(true);

    const res = await fetch(
      `${API_BASE}/api/support/${encodeURIComponent(ticketId)}/reply`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          accessKey: key,
          message,
        }),
      }
    );

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || "Failed to send reply");
    }

    setSupportReplyText("");
    await loadSupportTickets(key);
  } catch (err) {
    alert(err.message || "Failed to send reply");
  } finally {
    setSupportSending(false);
  }
}

  async function submitSupport() {
  if (supportMode === "public") {
    if (!supportForm.message.trim()) {
      alert("Please write your message");
      return;
    }

    try {
      setSupportSending(true);

      const res = await apiFetch(`${API_BASE}/api/support`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
  accessKey: supportForm.accessKey || "PUBLIC",
  username: supportForm.name || "Guest",
  contact: supportForm.contact || "",
  roomName: "",
  roomId: "",
  issueType: supportForm.issueType || "I want to buy a subscription",
  message: supportForm.message,
}),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data.error || "Failed to send support message");
      }

      alert("Support message sent");
      setSupportOpen(false);
      setSupportForm((current) => ({
        ...current,
        message: "",
      }));
    } catch (err) {
      alert(err.message || "Failed to send support message");
    } finally {
      setSupportSending(false);
    }

    return;
  }

  await sendSupportMessage();
}
async function subscribeAndGenerateAccessKey(e) {
  e?.preventDefault?.();
  if (!subscribeName || !subscribeContact || !subscribePlan || !subscribeUpiReference) {
    alert("Enter username, phone/email, and UPI payment reference number");
    return;
  }

  try {
    const { countryCode, timezone } = await getClientLocationInfo(60000);
    const res = await apiFetch(`${API_BASE}/api/subscribe/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: subscribeName,
        contact: subscribeContact,
        planId: subscribePlan.id,
        upiReference: subscribeUpiReference,
        countryCode,
        timezone,
      }),
    });

    const result = await res.json().catch(() => ({}));
    if (result.alreadySubmitted) {
  setPaymentRequestStatus(result);

  if (result.status === "approved" && result.accessKey) {
    alert(`Payment approved. Your Access Key is: ${result.accessKey}`);
  } else if (result.status === "rejected") {
    alert(result.message || "Your payment request was rejected.");
  } else {
    alert("Your payment request is already pending admin approval.");
  }

  return;
}

    if (!res.ok) {
      alert(result.error || "Subscription failed");
      return;
    }

    alert(
      "Payment submitted successfully. Please wait for admin approval. Your 5-digit Access Key will be generated after approval."
    );

    setSubscribeOpen(false);
    setSubscribeName("");
    setSubscribeContact("");
    setSubscribeUpiReference("");
    setGeneratedAccessKey("");
  } catch (err) {
    console.error("subscribe error:", err);
    alert("Subscription failed");
  }
}

async function adminCreateUser() {
  if (!adminPin || !newUserName.trim()) {
    alert("Enter admin PIN and username");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({
        username: newUserName.trim(),
        contact: newUserContact.trim(),
        accessKey: newUserAccessKey.trim() || undefined,
        subscriptionEnd: newUserEndDate,
        deviceLimit: Number(newUserDeviceLimit) || 2,
        status: "active",
        subscriptionStatus: "active",
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to create user");
      return;
    }

    alert(`User created successfully. Access Key: ${data.user?.accessKey || data.accessKey || "created"}`);
    setNewUserName("");
    setNewUserContact("");
    setNewUserAccessKey("");
    adminLoadUsers();
  } catch (err) {
    console.error("Create user error:", err);
    alert("Failed to create user");
  }
}

async function adminLoadUsers() {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  setAdminLoading(true);

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/users`, {
      headers: {
        "x-admin-pin": adminPin,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to load users");
      return;
    }

    const users = Array.isArray(data) ? data : data.users || [];
    setAdminUsers(users);
    setUserEditDrafts(
      users.reduce((acc, user) => {
        acc[user.id] = {
          username: user.username || "",
          contact: user.contact || "",
          accessKey: user.accessKey || "",
          subscriptionEnd: user.subscriptionEnd || user.subscription_end || "",
          deviceLimit: user.deviceLimit || user.device_limit || 2,
          status: user.status || "active",
          subscriptionStatus: user.subscriptionStatus || user.subscription_status || "active",
        };
        return acc;
      }, {})
    );
  } catch (err) {
    console.error("Load users error:", err);
    alert("Failed to load users");
  } finally {
    setAdminLoading(false);
  }
}

async function adminSaveUser(userId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const draft = userEditDrafts[userId];

  if (!draft) {
    alert("User details not found");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/users/${userId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({
        ...draft,
        deviceLimit: Number(draft.deviceLimit) || 2,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to update user");
      return;
    }

    alert("User updated");
    adminLoadUsers();
  } catch (err) {
    console.error("Save user error:", err);
    alert("Failed to update user");
  }
}

async function adminExtendUser(userId, days = 30) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/users/${userId}/extend`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({ days }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to extend subscription");
      return;
    }

    alert(`Subscription extended by ${days} days`);
    adminLoadUsers();
  } catch (err) {
    console.error("Extend user error:", err);
    alert("Failed to extend subscription");
  }
}

async function adminLoadRooms() {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  try {
    const query = adminRoomsAccessKey
      ? `?accessKey=${encodeURIComponent(adminRoomsAccessKey)}`
      : "";

    const res = await apiFetch(`${API_BASE}/api/admin/rooms${query}`, {
      headers: {
        "x-admin-pin": adminPin,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to load rooms");
      return;
    }

    setAdminRooms(Array.isArray(data) ? data : data.rooms || []);
  } catch (err) {
    console.error("Load rooms error:", err);
    alert("Failed to load rooms");
  }
}

async function adminDeleteRoom(roomId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const ok = window.confirm(`Delete room ${roomId}?`);
  if (!ok) return;

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/rooms/${encodeURIComponent(roomId)}`, {
      method: "DELETE",
      headers: {
        "x-admin-pin": adminPin,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to delete room");
      return;
    }

    alert("Room deleted");
    adminLoadRooms();
  } catch (err) {
    console.error("Delete room error:", err);
    alert("Failed to delete room");
  }
}

async function adminDeleteRoomsByAccessKey() {
  if (!adminPin || !adminRoomsAccessKey) {
    alert("Enter admin PIN and Access Key");
    return;
  }

  const ok = window.confirm(`Delete all rooms for Access Key ${adminRoomsAccessKey}?`);
  if (!ok) return;

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/rooms/delete-by-access-key`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({
        accessKey: adminRoomsAccessKey,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to delete rooms");
      return;
    }

    alert(`Deleted ${data.deleted || 0} room(s)`);
    adminLoadRooms();
  } catch (err) {
    console.error("Delete rooms by key error:", err);
    alert("Failed to delete rooms");
  }
}

async function adminDeleteAllRooms() {
  if (!adminDeleteKey) {
    alert("Enter admin delete key");
    return;
  }

  const ok = window.confirm("ADMIN: Delete all rooms for everyone?");
  if (!ok) return;

  try {
    const res = await apiFetch(`${API_BASE}/api/delete-all-rooms`, {
      method: "POST",
      headers: {
        "x-admin-key": adminDeleteKey,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to delete all rooms");
      return;
    }

    alert(`Deleted ${data.deleted || 0} room(s)`);
    setAdminRooms([]);
  } catch (err) {
    console.error("Admin delete all rooms error:", err);
    alert("Failed to delete all rooms");
  }
}

async function adminSavePlan(planId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const draft = planDrafts[planId];

  if (!draft) {
    alert("Plan details not found");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/plans/${planId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({
        name: draft.name,
        price: Number(draft.price),
        days: Number(draft.days),
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to update plan");
      return;
    }

    alert("Subscription plan updated");

    const refreshed = await apiFetch(`${API_BASE}/api/plans`).then((r) => r.json());
    setPlans(Array.isArray(refreshed) ? refreshed : []);
  } catch (err) {
    console.error("Save plan error:", err);
    alert("Failed to update plan");
  }
}

async function adminSearchSupport() {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  try {
    const query = adminAccessKeySearch
      ? `?accessKey=${encodeURIComponent(adminAccessKeySearch)}`
      : "";

    const res = await apiFetch(`${API_BASE}/api/admin/support${query}`, {
      headers: {
        "x-admin-pin": adminPin,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to load support");
      return;
    }

    setAdminSupportResults(Array.isArray(data) ? data : data.supportRequests || []);
  } catch (err) {
    console.error("Support search error:", err);
    alert("Failed to search support");
  }
}

async function adminLoadPayments() {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/payments`, {
      headers: {
        "x-admin-pin": adminPin,
      },
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to load payments");
      return;
    }

    setAdminPayments(Array.isArray(data) ? data : data.payments || []);
  } catch (err) {
    console.error("Load payments error:", err);
    alert("Failed to load payments");
  }
}

async function adminApprovePayment(paymentId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const ok = window.confirm("Approve this payment and generate Access Key?");
  if (!ok) return;

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/payments/${paymentId}/approve`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-admin-pin": adminPin,
  },
  body: JSON.stringify({
    comment: adminPaymentComments[paymentId] || "",
  }),
});

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to approve payment");
      return;
    }

    alert(`Payment approved. Access Key: ${data.accessKey || data.user?.accessKey}`);

setAdminPayments((current) =>
  current.filter((payment) => payment.id !== paymentId)
);

adminLoadPayments();
adminLoadUsers();
  } catch (err) {
    console.error("Approve payment error:", err);
    alert("Failed to approve payment");
  }
}

async function adminRejectPayment(paymentId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const reason = window.prompt("Reason for rejection", "Payment not verified");
  if (reason === null) return;

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/payments/${paymentId}/reject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({
        reason,
        comment: adminPaymentComments[paymentId] || reason,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to reject payment");
      return;
    }

    alert("Payment rejected");

setAdminPayments((current) =>
  current.filter((payment) => payment.id !== paymentId)
);

adminLoadPayments();
  } catch (err) {
    console.error("Reject payment error:", err);
    alert("Failed to reject payment");
  }
}
async function adminReplyToSupport(requestId) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  const message = adminReplyDrafts[requestId];

  if (!message || !message.trim()) {
    alert("Write a reply first");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/support/${requestId}/reply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({ message }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to send reply");
      return;
    }

    setAdminReplyDrafts((current) => ({
      ...current,
      [requestId]: "",
    }));

    alert("Reply sent");
    adminSearchSupport();
  } catch (err) {
    console.error("Admin reply error:", err);
    alert("Failed to send reply");
  }
}

async function adminUpdateTicketStatus(requestId, status) {
  if (!adminPin) {
    alert("Enter admin PIN");
    return;
  }

  try {
    const res = await apiFetch(`${API_BASE}/api/admin/support/${requestId}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": adminPin,
      },
      body: JSON.stringify({ status }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      alert(data.error || "Failed to update ticket");
      return;
    }

    if (status === "closed" || status === "solved") {
  setAdminSupportResults((current) =>
    current.filter((ticket) => ticket.id !== requestId)
  );
} else {
  adminSearchSupport();
}
  } catch (err) {
    console.error("Ticket status error:", err);
    alert("Failed to update ticket");
  }
}

  function prepareRoomLogin() {
    void loadChatRuntime().catch(() => {});
    void getClientLocationInfo(60000);
  }

  async function joinRoom() {
  if (!name || !accessKey || !room) {
    alert("Enter your name, Access Key and room number");
    return;
  }

    if (!apiKey) {
      alert("Missing VITE_STREAM_API_KEY in frontend .env");
      return;
    }

    setJoining(true);
    const currentDeviceId = getDeviceId();
    const streamUserId = createStreamUserId(accessKey, name, currentDeviceId);
    const privateRoomIdForLogin = createPrivateRoomId(accessKey, room);

    let chatClient = null;

    try {
      // Look up the alert location while the chat token request starts.
      const device = getClientDeviceInfo();
      const loginRequest = getClientLocationInfo(60000).then(location => apiFetch(`${API_BASE}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: name,
          accessKey,
          participantId: streamUserId,
          roomCode: room,
          privateRoomId: privateRoomIdForLogin,
          deviceId: currentDeviceId,
          ...device,
          ...location,
        }),
      }));
      const tokenRequest = apiFetch(`${API_BASE}/api/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: streamUserId,
          name: name || "Guest",
          username: name || "Guest",
          room: privateRoomIdForLogin,
          roomCode: room,
          accessKey,
        }),
      });

      // Login validation and Stream token creation are independent server calls.
      // Starting both together removes an entire network round trip from joining.
      const [loginRes, tokenRes, runtime] = await Promise.all([loginRequest, tokenRequest, loadChatRuntime()]);
      const [loginData, tokenData] = await Promise.all([
        loginRes.json().catch(() => ({})),
        tokenRes.json().catch(() => ({})),
      ]);

      if (!loginRes.ok) {
        throw new Error(loginData.error || "Login failed");
      }
      if (!tokenRes.ok) {
        throw new Error(tokenData.error || tokenData.details || "Failed to create token");
      }

      setLoggedUser(loginData.user);
      localStorage.setItem("logged_user", JSON.stringify(loginData.user));

      chatClient = getStreamClient(runtime.StreamChat);
      await connectStreamUserWithRetry(
        chatClient,
        {
          id: tokenData.userId || streamUserId,
          name: tokenData.name || name || "Guest",
        },
        tokenData.token,
      );
      const roomChannel = chatClient.channel("messaging", privateRoomIdForLogin, {
        name: `Room ${room}`,
        accessKey,
        roomCode: room,
      });
      // Open the room even if watch is slow. Messages catch up in the background.
      const watchResult = await Promise.race([
        ensureChannelWatched(roomChannel).then(() => ({ ready: true })).catch((error) => ({ error })),
        wait(ROOM_OPEN_WAIT_MS).then(() => ({ timedOut: true })),
      ]);
      if (watchResult.error && !/timeout/i.test(String(watchResult.error?.message || ""))) {
        // Non-timeout failures still retry once, then enter the room anyway.
        await wait(1200);
        await ensureChannelWatched(roomChannel).catch(() => {});
      }

      // WhatsApp-style 1:1 rooms — max 2 people, same display name allowed.
      try {
        const memberIds = getChannelMemberIds(roomChannel.state?.members);
        const myId = chatClient.userID;
        const alreadyIn = memberIds.includes(myId);
        const others = memberIds.filter((id) => id !== myId);
        if (!alreadyIn && others.length >= 2) {
          throw new Error("Room is full. Only 2 people can join this room.");
        }
        if (!alreadyIn) {
          await roomChannel.addMembers([myId]).catch(() => {});
        }
      } catch (memberErr) {
        if (String(memberErr?.message || "").includes("full")) {
          throw memberErr;
        }
        // Non-fatal if Stream already added us via token route.
      }

      setChatRuntime(runtime);
      setChannel(roomChannel);
      setClient(chatClient);
    } catch (err) {
      console.error("joinRoom error", err);
      if (chatClient?.userID) {
        await chatClient.disconnectUser().catch(() => {});
      }
      alert(err.message || "Join failed - see console");
    } finally {
      setJoining(false);
    }
  }

  async function clearChatForEveryone() {
    if (!channel || !client?.userID || clearingChat) return;

    const confirmed = window.confirm(
      `Clear every message in Room ${room} for all users? This cannot be undone.`
    );
    if (!confirmed) return;

    setClearingChat(true);

    try {
      const response = await apiFetch(`${API_BASE}/api/rooms/clear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accessKey,
          roomCode: room,
          roomId: channel.id,
          userId: client.userID,
        }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.error || data.details || "Failed to clear chat");
      }

      channel.state.clearMessages();
      alert("Chat cleared for everyone in this room.");
    } catch (error) {
      console.error("Clear chat error:", error);
      alert(error.message || "Failed to clear chat");
    } finally {
      setClearingChat(false);
    }
  }

  const exitRoom = async () => {
    try {
      if (client) {
        await client.disconnectUser();
      }
    } catch (err) {
      console.error("exitRoom error", err);
    } finally {
      setChannel(null);
      setClient(null);
      setName("");
      setAccessKey("");
      setRoom("");
      setLoggedUser(null);
      setJoining(false);
      setMediaPreview(null);
      setCallFullScreen(false);
    }
  };

  async function manageRoomsByAccessKey() {
    const key = String(accessKey || "").trim();

    if (!key) {
      alert("Enter your Access Key first");
      return;
    }

    const ok = window.confirm(
      "Manage Room will delete rooms linked to this Access Key only. Continue?"
    );
    if (!ok) return;

    try {
      const res = await apiFetch(`${API_BASE}/api/rooms/delete-by-access-key`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ accessKey: key }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        alert(data.error || "Failed to manage rooms");
        return;
      }

      alert(`Deleted ${data.deleted || 0} room(s) for this Access Key`);
    } catch (err) {
      console.error("Manage room error:", err);
      alert(err.message || "Failed to manage rooms");
    }
  }

  const normaliseMediaAttachment = (attachment) => {
    if (!attachment) return null;

    const url =
      attachment.asset_url ||
      attachment.image_url ||
      attachment.thumb_url ||
      attachment.og?.asset_url ||
      attachment.og?.image_url ||
      attachment.og?.thumb_url;

    if (!url) return null;

    const mime = String(attachment.mime_type || attachment.file?.mime_type || "").toLowerCase();
    const declaredType = String(attachment.type || "").toLowerCase();
    const looksLikeVideo =
      declaredType === "video" ||
      mime.startsWith("video/") ||
      /\.(mp4|mov|m4v|webm|ogg)(?:$|[?#])/i.test(url);
    const looksLikeImage =
      declaredType === "image" ||
      mime.startsWith("image/") ||
      Boolean(attachment.image_url || attachment.thumb_url) ||
      /\.(png|jpe?g|gif|webp|heic|avif)(?:$|[?#])/i.test(url);

    if (!looksLikeVideo && !looksLikeImage) return null;

    return {
      type: looksLikeVideo ? "video" : "image",
      url,
      thumb: attachment.thumb_url || attachment.image_url || url,
      title: attachment.title || attachment.name || attachment.fallback || "Media",
    };
  };

  const downloadMedia = async (media) => {
    if (!media?.url || mediaDownloads[media.url]?.status === "downloading") return;

    setMediaDownloads((current) => ({
      ...current,
      [media.url]: { status: "downloading", percent: 0, bytes: 0 },
    }));

    try {
      const response = await fetch(media.url);
      if (!response.ok) throw new Error(`Download failed (${response.status})`);

      const total = Number(response.headers.get("content-length") || 0);
      const reader = response.body?.getReader();
      const chunks = [];
      let received = 0;

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          setMediaDownloads((current) => ({
            ...current,
            [media.url]: {
              status: "downloading",
              bytes: received,
              percent: total ? Math.min(99, Math.round((received / total) * 100)) : null,
            },
          }));
        }
      } else {
        chunks.push(new Uint8Array(await response.arrayBuffer()));
        received = chunks[0].byteLength;
      }

      const blob = new Blob(chunks, {
        type: response.headers.get("content-type") || "application/octet-stream",
      });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = String(media.title || "sayup-media").replace(/[\\/:*?"<>|]+/g, "-");
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      setMediaDownloads((current) => ({
        ...current,
        [media.url]: { status: "complete", percent: 100, bytes: received },
      }));
    } catch (error) {
      console.error("Media download failed:", error);
      setMediaDownloads((current) => ({
        ...current,
        [media.url]: { status: "error", percent: null, bytes: 0 },
      }));
    }
  };

  const formatDownloadProgress = (media) => {
    const progress = mediaDownloads[media?.url];
    if (!progress) return "Download";
    if (progress.status === "complete") return "100%";
    if (progress.status === "error") return "Retry";
    if (Number.isFinite(progress.percent)) return `${progress.percent}%`;
    return `${Math.max(1, Math.round((progress.bytes || 0) / 1024))} KB`;
  };

  const openMediaPreview = (attachments, startIndex = 0, messageId) => {
    const items = (Array.isArray(attachments) ? attachments : [attachments])
      .map(normaliseMediaAttachment)
      .filter(Boolean);

    if (!items.length) return;

    const safeIndex = Math.min(Math.max(Number(startIndex) || 0, 0), items.length - 1);
    setMediaPreview({ items, index: safeIndex, messageId });
    document.activeElement?.blur?.();
  };


  const renderMessageAttachments = (attachments, messageId) => {
    const source = Array.isArray(attachments) ? attachments : [];
    const mediaItems = source.map(normaliseMediaAttachment);
    const visualItems = mediaItems.filter(Boolean);
    const otherAttachments = source.filter((_, index) => !mediaItems[index]);

    return (
      <>
        {visualItems.length > 0 && (
          <div className={`private-room-media-grid count-${Math.min(visualItems.length, 4)}`}>
            {visualItems.map((media, mediaIndex) => (
              <div
                key={`${media.url}-${mediaIndex}`}
                className="private-room-media-tile"
                onContextMenu={(event) => event.preventDefault()}
              >
                <button
                  type="button"
                  className="private-room-media-open"
                  onClick={() => openMediaPreview(source, mediaIndex, messageId)}
                  aria-label={`Open ${media.type} ${mediaIndex + 1} of ${visualItems.length}`}
                >
                  {media.type === "video" ? (
                    <>
                      <video src={media.url} preload="metadata" muted playsInline disablePictureInPicture controlsList="nodownload" />
                      <span className="private-room-media-play">▶</span>
                    </>
                  ) : (
                    <img src={media.url} alt={media.title || "Shared image"} draggable="false" />
                  )}
                </button>
                <button
                  type="button"
                  className="private-room-media-download"
                  onClick={() => downloadMedia(media)}
                  aria-label={`Download ${media.title || "media"}`}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>{formatDownloadProgress(media)}</span>
                </button>
                {visualItems.length > 1 && (
                  <span className="private-room-media-count">{mediaIndex + 1}/{visualItems.length}</span>
                )}
              </div>
            ))}
          </div>
        )}

        {otherAttachments.length > 0 && (
          <chatRuntime.Attachment attachments={otherAttachments} />
        )}
      </>
    );
  };



  const isAdminHostname = window.location.hostname === "sayup-admin.vercel.app";
  const isAdminPage =
    isAdminHostname ||
    window.location.pathname.replace(/\/+$/, "") === "/admin";

  if (isAdminPage) {
    return (
      <AdminDashboard
        API_BASE={API_BASE}
        onBack={() => {
          window.location.href = isAdminHostname
            ? "https://sayup-chat.vercel.app/"
            : "/";
        }}
      />
    );
  }

  if (!client) {
    const isMobile = viewportWidth < 768;
    const isCompact = viewportWidth < 1100;

    if (joining) {
      return (
        <main className="sayup-instant-room" aria-live="polite" aria-busy="true">
          <section className="sayup-instant-room-shell">
            <header className="sayup-instant-room-header">
              <span className="sayup-instant-room-avatar">
                {String(room || "S").slice(0, 1).toUpperCase()}
              </span>
              <span className="sayup-instant-room-title">
                <strong>Room {room}</strong>
                <small><i /> Online</small>
              </span>
              <span className="sayup-instant-room-support">
                <Headphones size={17} aria-hidden="true" /> Support
              </span>
            </header>
            <div className="sayup-instant-room-messages" aria-hidden="true">
              <span className="sayup-instant-room-date">Opening latest messages</span>
              <span className="sayup-instant-room-skeleton is-left" />
              <span className="sayup-instant-room-skeleton is-left is-short" />
              <span className="sayup-instant-room-skeleton is-right" />
            </div>
            <footer className="sayup-instant-room-composer">
              <span>＋</span>
              <div>Opening Room {room}…</div>
              <span>●</span>
            </footer>
          </section>
        </main>
      );
    }

    return (
      <div
        className="sayup-landing-page"
        style={{
          position: "fixed",
          inset: 0,
          width: "100%",
          minHeight: "100dvh",
          height: "auto",
          background: `
            radial-gradient(circle at 12% 10%, rgba(125,211,252,0.30), transparent 28%),
            radial-gradient(circle at 88% 12%, rgba(219,234,254,0.75), transparent 28%),
            radial-gradient(circle at 92% 92%, rgba(255,107,74,0.16), transparent 28%),
            linear-gradient(135deg, #f7fdff 0%, #eef8ff 43%, #fffaf7 100%)
          `,
          overflowX: "hidden",
          overflowY: "auto",
        }}
      >
        <div
          className="sayup-landing-stage"
          style={{
            position: "relative",
            minHeight: "100dvh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: isMobile ? "14px" : isCompact ? "24px" : "32px",
            boxSizing: "border-box",
          }}
        >
          <div className="sayup-landing-top-actions">
            <button
              className="sayup-support-button"
              type="button"
              onClick={() => openPublicSupport("I want to buy a subscription")}
            >
              <Headphones size={17} aria-hidden="true" />
              <span>Support</span>
            </button>
            <SayUpThemePicker value={uiTheme} onChange={setUiTheme} />
          </div>

          <div
            className="sayup-landing-layout"
            style={{
              width: "100%",
              maxWidth: 1320,
              display: "grid",
              gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : isCompact ? "0.9fr 1.1fr" : "1.05fr 0.95fr",
              gap: isMobile ? 16 : isCompact ? 26 : 44,
              alignItems: "center",
            }}
          >
            <div
              className="sayup-landing-hero"
              style={{
                color: "#071f2a",
                padding: isMobile ? "8px 2px 0" : isCompact ? "10px 4px" : "16px 8px",
              }}
            >
              <div
                className="sayup-landing-brand"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 10,
                  marginBottom: isMobile ? 12 : isCompact ? 22 : 30,
                  fontWeight: 900,
                  color: "#061821",
                  fontSize: 18,
                }}
              >
                <span
                  className="sayup-brand-mark"
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 12,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#061821",
                    color: "#67e8f9",
                    boxShadow: "0 12px 30px rgba(15,23,42,0.16)",
                  }}
                >
                  <SayUpLogo />
                </span>
                SayUp
              </div>

              <div
                style={{
                  textTransform: "uppercase",
                  letterSpacing: 4,
                  color: "#64748b",
                  fontSize: isMobile ? 10 : 13,
                  fontWeight: 900,
                  marginBottom: 18,
                }}
              >
                Conversations, kept close
              </div>

              <h1
                style={{
                  margin: 0,
                  fontSize: isMobile ? "clamp(38px, 11vw, 54px)" : isCompact ? "clamp(52px, 6vw, 70px)" : "clamp(66px, 5.5vw, 82px)",
                  lineHeight: 0.96,
                  letterSpacing: isMobile ? -2 : -3,
                  fontWeight: 950,
                  color: "#061821",
                }}
              >
                Stay close.
                <br />
                <span style={{ color: "#b58a48" }}>Say it.</span>
              </h1>

              <p
                style={{
                  maxWidth: isMobile ? "100%" : 560,
                  margin: isMobile ? "14px 0 16px" : isCompact ? "20px 0 24px" : "24px 0 28px",
                  color: "#475569",
                  fontSize: isMobile ? 14 : isCompact ? 16 : 18,
                  lineHeight: 1.55,
                  fontWeight: 600,
                }}
              >
                A calm place for conversations, calls, shared moments, and support.
              </p>

              {!isMobile && (
                <div
                  style={{
                    width: "min(520px, 100%)",
                    background: "rgba(255,255,255,0.80)",
                    border: "1px solid rgba(15,23,42,0.08)",
                    borderRadius: 24,
                    padding: 20,
                    boxShadow: "0 22px 60px rgba(15,23,42,0.08)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginBottom: 14,
                      color: "#64748b",
                      fontWeight: 800,
                    }}
                  >
                    <span>
                      <span style={{ color: "#10b981" }}>●</span> Quietly connected
                    </span>
                    <span>now</span>
                  </div>
                  <div
                    style={{
                      height: 9,
                      width: "72%",
                      borderRadius: 99,
                      background: "#dbeafe",
                      marginBottom: 8,
                    }}
                  />
                  <div
                    style={{
                      height: 9,
                      width: "58%",
                      borderRadius: 99,
                      background: "#99f6e4",
                      marginBottom: 8,
                    }}
                  />
                  <div
                    style={{
                      height: 9,
                      width: "68%",
                      borderRadius: 99,
                      background: "#fecaca",
                      marginBottom: 18,
                    }}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: 12,
                        background: "#061821",
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: 900,
                      }}
                    >
                      M
                    </div>
                    <div>
                      <div style={{ fontWeight: 900, color: "#061821" }}>Morning, team</div>
                      <div style={{ color: "#64748b", fontWeight: 600 }}>Everything is ready for today.</div>
                    </div>
                    <div style={{ marginLeft: "auto", color: "#94a3b8", fontWeight: 800 }}>09:41</div>
                  </div>
                </div>
              )}

              {!isMobile && (
              <div
                style={{
                  display: "flex",
                  gap: isMobile ? 22 : 38,
                  marginTop: isMobile ? 12 : 22,
                  color: "#061821",
                }}
              >
                <div>
                  <div style={{ fontWeight: 950, fontSize: 22 }}>01</div>
                  <div style={{ color: "#64748b", fontWeight: 700, fontSize: 13 }}>private by default</div>
                </div>
                <div>
                  <div style={{ fontWeight: 950, fontSize: 22 }}>24/7</div>
                  <div style={{ color: "#64748b", fontWeight: 700, fontSize: 13 }}>support access</div>
                </div>
              </div>
              )}
            </div>

            <div
              className="sayup-auth-card"
              style={{
                width: "100%",
                maxWidth: isMobile ? "100%" : 500,
                justifySelf: isMobile ? "center" : "end",
                background: "rgba(255,255,255,0.92)",
                border: "1px solid rgba(15,23,42,0.08)",
                borderRadius: isMobile ? 22 : 30,
                padding: isMobile ? 16 : isCompact ? 24 : 28,
                boxShadow: "0 30px 90px rgba(15,23,42,0.16)",
                boxSizing: "border-box",
              }}
            >
              <div className="sayup-auth-top" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: isMobile ? 16 : 22 }}>
                <div
                  className="sayup-card-mark"
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 16,
                    background: "#061821",
                    color: "#67e8f9",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 26,
                    boxShadow: "0 12px 30px rgba(15,23,42,0.16)",
                  }}
                >
                  <SayUpLogo alt="SayUp" />
                </div>
                <div
                  className="sayup-secure-pill"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 13px",
                    borderRadius: 999,
                    border: "1px solid #e2e8f0",
                    color: "#334155",
                    fontWeight: 900,
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: "#0b6b57" }}>●</span> Securely connected
                </div>
              </div>

              <div
                className="sayup-auth-tabs"
                style={{
                  textTransform: "uppercase",
                  letterSpacing: 3,
                  color: "#64748b",
                  fontSize: 12,
                  fontWeight: 900,
                  marginBottom: 12,
                }}
              >
                Your people, in one place
              </div>

              <h2
                style={{
                  margin: 0,
                  color: "#061821",
                  fontSize: isMobile ? 32 : isCompact ? 38 : 44,
                  lineHeight: 1,
                  letterSpacing: -2,
                  fontWeight: 950,
                }}
              >
                Welcome back.
              </h2>
              <p style={{ margin: isMobile ? "10px 0 16px" : "12px 0 18px", color: "#64748b", lineHeight: 1.5, fontWeight: 600, fontSize: isMobile ? 14 : 15 }}>
                Login with your Access Key or subscribe to get a new one.
              </p>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 4,
                  padding: 5,
                  borderRadius: 14,
                  background: "#eaf1f6",
                  marginBottom: isMobile ? 16 : 20,
                }}
              >
                <button
                  type="button"
                  onClick={() => setAuthMode("login")}
                  style={{
                    border: "none",
                    borderRadius: 11,
                    padding: "12px 10px",
                    background: authMode === "login" ? "#ffffff" : "transparent",
                    color: authMode === "login" ? "#061821" : "#64748b",
                    fontWeight: 900,
                    cursor: "pointer",
                    boxShadow: authMode === "login" ? "0 8px 18px rgba(15,23,42,0.08)" : "none",
                  }}
                >
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode("signup")}
                  style={{
                    border: "none",
                    borderRadius: 11,
                    padding: "12px 10px",
                    background: authMode === "signup" ? "#ffffff" : "transparent",
                    color: authMode === "signup" ? "#061821" : "#64748b",
                    fontWeight: 900,
                    cursor: "pointer",
                    boxShadow: authMode === "signup" ? "0 8px 18px rgba(15,23,42,0.08)" : "none",
                  }}
                >
                  Sign Up
                </button>
              </div>

              {authMode === "login" ? (
                <>
                  <label style={{ display: "block", color: "#334155", fontWeight: 900, fontSize: 13, marginBottom: 8 }}>
                    Display name
                  </label>
                  <input
                    className="sayup-auth-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onFocus={prepareRoomLogin}
                    placeholder="Any name"
                    style={{ ...supportInputStyle, marginBottom: 14 }}
                  />

                  <label style={{ display: "block", color: "#334155", fontWeight: 900, fontSize: 13, marginBottom: 8 }}>
                    Access Key
                  </label>
                  <input
                    className="sayup-auth-input"
                    value={accessKey}
                    onChange={(e) => setAccessKey(e.target.value)}
                    onFocus={prepareRoomLogin}
                    placeholder="Enter Access Key"
                    style={{ ...supportInputStyle, marginBottom: 14 }}
                  />

                  <label style={{ display: "block", color: "#334155", fontWeight: 900, fontSize: 13, marginBottom: 8 }}>
                    Room code
                  </label>
                  <input
                    className="sayup-auth-input"
                    value={room}
                    onChange={(e) => setRoom(e.target.value)}
                    onFocus={prepareRoomLogin}
                    placeholder="Enter room code"
                    style={{ ...supportInputStyle, marginBottom: 18 }}
                  />

                  <button
                    className="sayup-enter-button"
                    onClick={joinRoom}
                    disabled={joining}
                    style={{
                      width: "100%",
                      height: isMobile ? 48 : 52,
                      border: "none",
                      borderRadius: 14,
                      cursor: joining ? "not-allowed" : "pointer",
                      color: "#fff",
                      fontSize: 16,
                      fontWeight: 950,
                      background: "#061821",
                      boxShadow: "0 16px 34px rgba(15,23,42,0.20)",
                    }}
                  >
                    {joining ? "Entering..." : "Enter SayUp →"}
                  </button>

                  <button
                    className="sayup-manage-button"
                    type="button"
                    onClick={manageRoomsByAccessKey}
                    style={{
                      width: "100%",
                      marginTop: 10,
                      padding: 12,
                      borderRadius: 14,
                      border: "1px solid #fee2e2",
                      background: "#fff5f5",
                      color: "#991b1b",
                      fontWeight: 900,
                      cursor: "pointer",
                    }}
                  >
                    Manage Room
                  </button>
                </>
              ) : (
                <>
                  <div className="sayup-package-heading" style={{ color: "#334155", fontWeight: 900, marginBottom: 12 }}>
                    Choose your package
                  </div>
                  <div style={{ display: "grid", gap: 10 }}>
                    {plans.length > 0 ? (
                      plans.map((plan) => (
                        <div
                          key={plan.id}
                          className="sayup-plan-card"
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr auto",
                            alignItems: "center",
                            gap: 12,
                            padding: 14,
                            borderRadius: 18,
                            background: "#f8fafc",
                            border: "1px solid #e2e8f0",
                          }}
                        >
                          <div>
                            <div className="sayup-plan-name" style={{ color: "#061821", fontWeight: 950 }}>{plan.name}</div>
                            <div className="sayup-plan-meta" style={{ color: "#64748b", fontSize: 12, fontWeight: 700 }}>
                              {plan.days} days · 2 devices · Support
                            </div>
                          </div>
                          <div style={{ textAlign: "right" }}>
                            <div className="sayup-plan-price" style={{ color: "#0f766e", fontWeight: 950, marginBottom: 7 }}>{paymentSettings.currencyCode} {plan.price}</div>
                            <button
                              className="sayup-plan-button"
                              type="button"
                              onClick={() => {
                                setSubscribePlan(plan);
                                setPaymentRequestStatus(null);
                                setSubscribeName(name || "");
                                setSubscribeContact("");
                                setGeneratedAccessKey("");
                                setSubscribeOpen(true);
                              }}
                              style={{
                                border: "none",
                                borderRadius: 999,
                                padding: "8px 12px",
                                background: "#0f766e",
                                color: "#fff",
                                fontWeight: 900,
                                cursor: "pointer",
                              }}
                            >
                              Subscribe
                            </button>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div
                        style={{
                          padding: 16,
                          borderRadius: 16,
                          background: "#fff7ed",
                          color: "#9a3412",
                          fontWeight: 800,
                        }}
                      >
                        Packages are loading. If they do not appear, check backend /api/plans.
                      </div>
                    )}
                  </div>

                </>
              )}

              <div className="sayup-privacy-note" style={{ marginTop: 18, color: "#10b981", fontSize: 13, fontWeight: 800 }}>
                ● No tracking. No noisy notifications. Just your private conversations.
              </div>
            </div>
          </div>
        </div>
        {subscribeOpen && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 2600,
              background: "rgba(0,0,0,0.55)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 18,
              boxSizing: "border-box",
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: 430,
                background: "#ffffff",
                borderRadius: 24,
                padding: 20,
                boxShadow: "0 24px 70px rgba(0,0,0,0.32)",
                boxSizing: "border-box",
              }}
            >
              <h2 style={{ margin: "0 0 8px", color: "#17343a" }}>
                Subscribe to {subscribePlan?.name}
              </h2>

              <p style={{ margin: "0 0 16px", color: "#64748b" }}>
                {paymentSettings.currencyCode} {subscribePlan?.price} · {subscribePlan?.days} days · 1 Access Key · 2 devices only
              </p>
              <div
  style={{
    background: "#ecfdf5",
    border: "1px solid #10b981",
    borderRadius: 16,
    padding: 14,
    marginBottom: 12,
    color: "#064e3b",
  }}
>
  <div style={{ fontWeight: 900, marginBottom: 6 }}>
    Pay first using UPI
  </div>

  <div style={{ fontSize: 14, marginBottom: 4 }}>
    <strong>Amount:</strong> {paymentSettings.currencyCode} {subscribePlan?.price}
  </div>

  <div style={{ fontSize: 14, marginBottom: 4 }}>
    <strong>Currency:</strong> {paymentSettings.currencyName} ({paymentSettings.currencyCode})
  </div>

  <div style={{ fontSize: 14, marginBottom: 4 }}>
    <strong>UPI ID:</strong> {paymentSettings.upiId}
  </div>

  <div style={{ fontSize: 14, marginBottom: 8 }}>
    <strong>Name:</strong> {paymentSettings.upiName}
  </div>

  <a
    href={`upi://pay?pa=${encodeURIComponent(paymentSettings.upiId)}&pn=${encodeURIComponent(paymentSettings.upiName)}&am=${encodeURIComponent(subscribePlan?.price || "")}&cu=${encodeURIComponent(paymentSettings.currencyCode || "AED")}`}
    style={{
      display: "inline-block",
      textDecoration: "none",
      background: "#0f766e",
      color: "#fff",
      fontWeight: 800,
      borderRadius: 999,
      padding: "9px 14px",
      fontSize: 13,
      marginBottom: 8,
    }}
  >
    Pay Now by UPI
  </a>

  <div style={{ fontSize: 12, color: "#64748b" }}>
    After payment, enter the UPI transaction/reference number below and submit for admin approval.
  </div>
</div>

              <input
                value={subscribeName}
                onChange={(e) => setSubscribeName(e.target.value)}
                placeholder="Choose username"
                style={supportInputStyle}
              />

              <input
                value={subscribeContact}
                onChange={(e) => setSubscribeContact(e.target.value)}
                placeholder="Phone or email"
                style={supportInputStyle}
              />
              <input
                value={subscribeUpiReference}
                onChange={(e) => setSubscribeUpiReference(e.target.value)}
                placeholder="Enter UPI transaction/reference number after payment"
                style={supportInputStyle}
              />

              {generatedAccessKey && (
                <div
                  style={{
                    background: "#ecfdf5",
                    border: "1px solid #10b981",
                    borderRadius: 16,
                    padding: 14,
                    marginBottom: 12,
                    color: "#065f46",
                    fontWeight: 800,
                    textAlign: "center",
                  }}
                >
                  <div>Your Access Key</div>
                  <div style={{ fontSize: 28, letterSpacing: 4 }}>
                    {generatedAccessKey}
                  </div>
                  <div style={{ fontSize: 12, marginTop: 6 }}>
                    This Access Key works on 2 devices only. It has been filled into the login form.
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={subscribeAndGenerateAccessKey}
                style={{
                  width: "100%",
                  height: 46,
                  borderRadius: 999,
                  border: "none",
                  background: "linear-gradient(180deg, #34d399 0%, #059669 100%)",
                  color: "#fff",
                  fontWeight: 800,
                  cursor: "pointer",
                  marginBottom: 10,
                }}
              >
                Submit Payment for Approval
              </button>

              <button
  type="button"
  onClick={() => setSubscribeOpen(false)}
                style={{
                  width: "100%",
                  height: 46,
                  borderRadius: 999,
                  border: "1px solid #cbd5e1",
                  background: "#fff",
                  color: "#334155",
                  fontWeight: 800,
                  cursor: "pointer",
                }}
              >
                Close
              </button>
            </div>
          </div>
        )}

        <SupportModal
  open={supportOpen}
  mode={supportMode}
  form={supportForm}
  onChange={updateSupportForm}
  onClose={() => setSupportOpen(false)}
  onSubmit={submitSupport}
  sending={supportSending}
  tickets={supportTickets}
  loading={supportLoading}
  replyText={supportReplyText}
  setReplyText={setSupportReplyText}
  onReply={replyToSupportTicket}
/>
      </div>
    );
  }

  if (!channel || !chatRuntime) {
    return <div style={{ padding: 20 }}>Loading chat...</div>;
  }

  const { Chat, Channel, Thread, Window } = chatRuntime;

  return (
    <RoomPresenceProvider apiBase={API_BASE} accessKey={loggedUser?.accessKey}
      deviceId={getDeviceId()} roomId={channel.id} name={name} client={client} channel={channel}>
    <div
      className="private-room-chat-page"
      style={{
        background: "linear-gradient(145deg, #eee5d8 0%, #f8f4ed 52%, #e9dfd0 100%)",
        display: "flex",
        justifyContent: "center",
        alignItems: "stretch",
        padding: isMobile ? 0 : 16,
        boxSizing: "border-box",
        ...(isMobile ? null : { minHeight: "100dvh" }),
      }}
    >
      <div
        className="private-room-chat-shell"
        style={{
          width: "100%",
          maxWidth: 1180,
          margin: "0 auto",
          borderRadius: isMobile ? 0 : 24,
          background: "#f7f2ea",
          boxShadow: isMobile ? "none" : "0 28px 90px rgba(65, 48, 31, 0.22)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          position: "relative",
          ...(isMobile ? null : { height: "calc(100dvh - 32px)" }),
        }}
      >
        <style>{`
          .str-chat,
          .str-chat__channel,
          .str-chat__container,
          .str-chat__main-panel,
          .str-chat__main-panel-inner,
          .str-chat__message-list,
          .str-chat__list,
          .str-chat__list-scroll,
          .str-chat__window {
            width: 100% !important;
            max-width: none !important;
            min-width: 0 !important;
            box-sizing: border-box !important;
          }

          .str-chat__channel {
            display: flex !important;
            position: relative !important;
          }

          .str-chat__main-panel {
            flex: 1 1 auto !important;
          }

          .str-chat__thread {
            position: absolute !important;
            top: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            width: min(430px, 100%) !important;
            max-width: 100% !important;
            z-index: 500 !important;
            background: #ffffff !important;
            box-shadow: -12px 0 35px rgba(15, 23, 42, 0.18) !important;
          }

          .str-chat__message-list-scroll {
            padding-inline: 0 !important;
          }

          .str-chat__message-simple,
          .str-chat__message-simple-inner,
          .str-chat__message-text,
          .str-chat__message-text-inner {
            background: transparent !important;
            border: 0 !important;
            box-shadow: none !important;
            padding: 0 !important;
            margin: 0 !important;
            max-width: 100% !important;
          }

          .str-chat__message-simple__actions,
          .str-chat__message-options {
            opacity: 0;
            transition: opacity 0.15s ease;
          }

          [data-message-id]:hover .str-chat__message-simple__actions,
          [data-message-id]:hover .str-chat__message-options {
            opacity: 1;
          }

          .str-chat__message-input {
            width: 100% !important;
            background: transparent !important;
          }

          @media (max-width: 768px) {
            .str-chat__thread {
              width: 100% !important;
            }
          }
        `}</style>

        <ChatMessageActionsContext.Provider value={{ client, name, accessKey,
          renderMessageAttachments, toggleBookmark, bookmarkedIds,
          normaliseMediaAttachment, openMediaPreview, pendingDeleteIds, setMessageDeletePending, closeDeletedMedia }}>
        <ChatRuntimeContext.Provider value={chatRuntime}>
        <Chat client={client} theme="messaging light">
          <ChatConnectionRecovery client={client} channel={channel} />
          <Channel
            channel={channel}
            Attachment={CustomAttachment}
            Message={MyMessage}
            reactionOptions={streamReactionOptions}
            QuotedMessagePreview={WhatsAppQuotedMessagePreview}
            SendButton={KeepTypingSendButton}
            TypingIndicator={HiddenBottomIndicator}
            MessageNotification={HiddenBottomIndicator}
          >
            <RoomReadReceiptCoordinator
              channel={channel}
              clientUserId={client.userID}
            >
              <SyncChatViewport channelId={channel.cid} />
              <Window>
              <div
                style={{
                  height: "100%",
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  background: "#f7f2ea",
                }}
              >
                <WebRTCCall
                  roomId={privateRoomId}
                  displayRoomId={room}
                  myName={name}
                  onExitRoom={exitRoom}
                  onOpenSupport={openRoomSupport}
                  onFullscreenChange={setCallFullScreen}
                  onClearChat={clearChatForEveryone}
                  clearingChat={clearingChat}
                  onOpenV2={openRoomTools}
                />

                {!isOnline && (
                  <div className="sayup-offline-banner" role="status">
                    Weak network · staying online and retrying in the background
                  </div>
                )}

                <div
                  className="private-room-message-area"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "hidden",
                    padding: isMobile ? "12px 0 8px" : "18px 18px 12px",
                    backgroundColor: "#f7f2ea",
                    backgroundImage: `
                      radial-gradient(circle at 18% 12%, rgba(181,138,72,0.065), transparent 26%),
                      radial-gradient(circle at 82% 78%, rgba(11,107,87,0.05), transparent 24%),
                      radial-gradient(rgba(90,73,50,0.055) 0.7px, transparent 0.8px)
                    `,
                    backgroundSize: "auto, auto, 22px 22px",
                    backgroundPosition: "0 0, 0 0, 0 0",
                  }}
                >
                  <LatestMessageList key={channel.cid} channelId={channel.cid} />
                  <FloatingReactions key={channel.cid} channel={channel} />
                </div>

                <div
                  className="private-room-message-composer"
                  inert={callFullScreen}
                  style={{
                    flexShrink: 0,
                    padding: "6px 9px max(6px, env(safe-area-inset-bottom))",
                    background: "rgba(250,247,241,0.98)",
                    backdropFilter: "blur(10px)",
                    borderTop: "1px solid rgba(91,70,43,0.10)",
                    zIndex: 90,
                  }}
                >
                  <div style={{ width: "100%", minWidth: 0 }}>
                    <ReliableMessageInput
                      grow
                      audioRecordingEnabled
                      asyncMessagesMultiSendEnabled
                      audioRecordingConfig={audioRecordingConfig}
                      additionalTextareaProps={{
                        placeholder: "Type a message",
                        enterKeyHint: "send",
                        autoCapitalize: "sentences",
                        autoCorrect: "on",
                        autoComplete: "off",
                        spellCheck: true,
                      }}
                    />
                  </div>
                </div>
              </div>
              </Window>

              <Thread />
            </RoomReadReceiptCoordinator>
          </Channel>
        </Chat>
        </ChatRuntimeContext.Provider>
        </ChatMessageActionsContext.Provider>

        <SupportModal
  open={supportOpen}
  mode={supportMode}
  form={supportForm}
  onChange={updateSupportForm}
  onClose={() => setSupportOpen(false)}
  onSubmit={submitSupport}
  sending={supportSending}
  tickets={supportTickets}
  loading={supportLoading}
  replyText={supportReplyText}
  setReplyText={setSupportReplyText}
  onReply={replyToSupportTicket}
/>

        <SayUpV2Hub
          open={v2Open}
          onClose={() => setV2Open(false)}
          initialTab={v2InitialTab}
          channel={channel}
          currentUserId={client?.userID}
          room={room}
          bookmarkedIds={bookmarkedIds}
          pendingDeleteIds={pendingDeleteIds}
          onOpenMedia={openMediaPreview}
          onJumpToMessage={jumpToMessage}
          uiTheme={uiTheme}
          onUiThemeChange={setUiTheme}
        />

        {mediaPreview?.items?.length > 0 && !pendingDeleteIds.has(mediaPreview.messageId) && (() => {
          const currentMedia = mediaPreview.items[mediaPreview.index] || mediaPreview.items[0];
          const hasMultiple = mediaPreview.items.length > 1;
          const goPrevious = () =>
            setMediaPreview((current) => current && ({
              ...current,
              index: (current.index - 1 + current.items.length) % current.items.length,
            }));
          const goNext = () =>
            setMediaPreview((current) => current && ({
              ...current,
              index: (current.index + 1) % current.items.length,
            }));

          return (
            <div className="private-room-media-viewer" role="dialog" aria-modal="true">
              <div className="private-room-media-viewer-topbar">
                <button
                  type="button"
                  className="private-room-media-back"
                  onClick={() => setMediaPreview(null)}
                >
                  ← Back to chat
                </button>
                {hasMultiple && (
                  <span className="private-room-media-position">
                    {mediaPreview.index + 1} / {mediaPreview.items.length}
                  </span>
                )}
              </div>

              <div className="private-room-media-viewer-stage">
                {currentMedia.type === "video" ? (
                  <video
                    key={currentMedia.url}
                    src={currentMedia.url}
                    controls
                    controlsList="nodownload"
                    disablePictureInPicture
                    autoPlay
                    playsInline
                    className="private-room-media-viewer-content"
                    onContextMenu={(event) => event.preventDefault()}
                  />
                ) : (
                  <img
                    src={currentMedia.url}
                    alt={currentMedia.title || "Shared media"}
                    className="private-room-media-viewer-content"
                    draggable="false"
                    onContextMenu={(event) => event.preventDefault()}
                  />
                )}

                {hasMultiple && (
                  <>
                    <button
                      type="button"
                      className="private-room-media-nav is-previous"
                      onClick={goPrevious}
                      aria-label="Previous media"
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      className="private-room-media-nav is-next"
                      onClick={goNext}
                      aria-label="Next media"
                    >
                      ›
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="private-room-media-viewer-download"
                  onClick={() => downloadMedia(currentMedia)}
                >
                  <Download size={18} aria-hidden="true" />
                  <span>{formatDownloadProgress(currentMedia)}</span>
                </button>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
    </RoomPresenceProvider>
  );
}
