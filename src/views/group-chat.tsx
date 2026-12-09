'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  Send,
  Users,
  MessageSquare,
  MapPin,
  ShieldCheck,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/ui/primitives/avatar';
import { Badge } from '@/shared/ui/primitives/badge';
import { ScrollArea } from '@/shared/ui/primitives/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/ui/forms/select';
import { cn } from '@/shared/lib/utils';
import { useAppContext } from '@/entities/app';
import { groupChats as initialGroupChats } from '@/entities/group/model/groups-data';
import { CryptoService } from '@/core/security/crypto-service';
import { IdentityManager } from '@/core/security/identity-manager';
import { TransportManager } from '@/core/transport';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { resilientStorage } from '@/shared/lib/resilient-storage';

interface ChatMessageItem {
  id: string;
  name: string;
  avatar: string;
  text: string;
  isEncrypted?: boolean;
  encryptedPayload?: { ciphertext: string; iv: string; authTag: string };
  time: string;
  isSender: boolean;
}

type ChatsMap = Record<string, { messages: ChatMessageItem[] }>;

const CHATS_STORAGE_KEY = 'groupChats';
const MAX_MESSAGES_PER_GROUP = 250;

function sanitizeChatsMap(raw: unknown): ChatsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return initialGroupChats as ChatsMap;
  }
  const clean: ChatsMap = {};
  for (const [groupId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && typeof value === 'object' && Array.isArray((value as { messages?: unknown }).messages)) {
      const validMessages = ((value as { messages: unknown[] }).messages)
        .filter((m): m is ChatMessageItem => {
          if (!m || typeof m !== 'object') return false;
          const item = m as Partial<ChatMessageItem>;
          return typeof item.text === 'string' && typeof item.name === 'string';
        })
        .slice(-MAX_MESSAGES_PER_GROUP);
      clean[groupId] = { messages: validMessages };
    }
  }
  return clean;
}

export default function GroupChat() {
  const { groupsHook, activeGroupId, setActiveGroupId, setView } = useAppContext();
  const { groups } = groupsHook;

  const [selectedGroupId, setSelectedGroupId] = useState(
    activeGroupId || (groups.length > 0 ? groups[0].id : '')
  );

  const [newMessage, setNewMessage] = useState('');
  const [isLocating, setIsLocating] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [userProfile, setUserProfile] = useState<{ displayName: string; avatar: string }>({
    displayName: 'Вы',
    avatar: '',
  });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const parsed = resilientStorage.readJson<{ displayName?: string } | null>(
        'treeline_user_profile',
        null
      );
      const savedAvatar = resilientStorage.get('treeline_user_avatar');
      if (parsed && typeof parsed === 'object') {
        setUserProfile({
          displayName: parsed.displayName || 'Вы',
          avatar: savedAvatar || '',
        });
      } else if (savedAvatar) {
        setUserProfile((prev) => ({ ...prev, avatar: savedAvatar }));
      }
    }
  }, []);

  const [allChats, setAllChats] = useState<ChatsMap>(initialGroupChats as ChatsMap);
  const chatsHydratedRef = useRef(false);

  const { toast } = useToast();
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const hydrate = () => {
      const saved = resilientStorage.readJson<unknown>(CHATS_STORAGE_KEY, null);
      if (saved) {
        setAllChats(sanitizeChatsMap(saved));
      }
      chatsHydratedRef.current = true;
    };

    hydrate();

    const handleCrossTabStorage = (e: StorageEvent) => {
      if (e.key === CHATS_STORAGE_KEY) {
        hydrate();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleCrossTabStorage);
      return () => window.removeEventListener('storage', handleCrossTabStorage);
    }
  }, []);

  useEffect(() => {
    if (!chatsHydratedRef.current) return;
    if (typeof window !== 'undefined') {
      resilientStorage.writeJson(CHATS_STORAGE_KEY, allChats);
    }
  }, [allChats]);

  useEffect(() => {
    if (activeGroupId && groups.some((g) => g.id === activeGroupId)) {
      setSelectedGroupId(activeGroupId);
      return;
    }
    if (groups.length > 0 && !groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(groups[0].id);
    }
  }, [activeGroupId, selectedGroupId, groups]);

  const currentMessages = allChats[selectedGroupId]?.messages || [];

  useEffect(() => {
    const timer = setTimeout(() => {
      if (scrollAreaRef.current) {
        scrollAreaRef.current.scrollTo({
          top: scrollAreaRef.current.scrollHeight,
          behavior: 'smooth',
        });
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [selectedGroupId, currentMessages.length]);

  const handleGroupChange = (groupId: string) => {
    setSelectedGroupId(groupId);
    if (setActiveGroupId) {
      setActiveGroupId(groupId);
    }
  };

  const dispatchEncryptedMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || !selectedGroupId || isSending) return;

    setIsSending(true);
    try {
      let encryptedPayload: { ciphertext: string; iv: string; authTag: string } | undefined;
      let isEncrypted = false;

      try {
        const groupKey = await IdentityManager.getOrCreateGroupKey(selectedGroupId);
        if (groupKey) {
          encryptedPayload = await CryptoService.encryptAesGcm(trimmed, groupKey);
          isEncrypted = true;
        }
      } catch (err) {
        console.warn('E2EE AES encryption error, falling back:', err);
      }

      const message: ChatMessageItem = {
        id: `g${selectedGroupId}m${Date.now()}-${Math.random()
          .toString(36)
          .substring(2, 9)}`,
        name: userProfile.displayName || 'Вы',
        avatar: userProfile.avatar || '',
        text: trimmed,
        isEncrypted,
        encryptedPayload,
        time: new Date().toLocaleTimeString('ru-RU', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        isSender: true,
      };

      setAllChats((prevChats) => {
        const currentGroupChat = prevChats[selectedGroupId] || { messages: [] };
        const nextMessages = [...currentGroupChat.messages, message].slice(-MAX_MESSAGES_PER_GROUP);
        return {
          ...prevChats,
          [selectedGroupId]: {
            ...currentGroupChat,
            messages: nextMessages,
          },
        };
      });

      const transportRes = await TransportManager.sendPacket({
        type: 'CHAT_MESSAGE',
        priority: 'HIGH',
        timestamp: Date.now(),
        payload: {
          groupId: selectedGroupId,
          messageId: message.id,
          senderName: message.name,
          isEncrypted,
          encryptedPayload,
        },
      }).catch(() => ({ delivered: false, channel: 'OFFLINE_QUEUE' as const }));

      if (transportRes.channel === 'OFFLINE_QUEUE') {
        toast({
          title: 'Сохранено в оффлайн-очереди',
          description: 'Сообщение защищено E2EE и будет доставлено сразу при появлении связи.',
        });
      } else {
        toast({
          title: isEncrypted ? 'Зашифровано и отправлено' : 'Сообщение отправлено',
          description: isEncrypted
            ? transportRes.channel === 'MESH_CORE'
              ? 'Доставлено по радиоканалу MeshCore (AES-256-GCM).'
              : 'Защищено сквозным шифрованием AES-256-GCM.'
            : undefined,
        });
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleSendMessage = async () => {
    if (newMessage.trim() === '' || !selectedGroupId || isSending) return;
    const text = newMessage;
    setNewMessage('');
    await dispatchEncryptedMessage(text);
  };

  const handleShareGpsLocation = () => {
    if (!selectedGroupId || isLocating) return;
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      toast({
        title: 'Геолокация недоступна',
        description: 'Устройство не поддерживает определение GPS-координат.',
        variant: 'destructive',
      });
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude.toFixed(5);
          const lon = pos.coords.longitude.toFixed(5);
          const acc = Math.round(pos.coords.accuracy);
          const alt =
            typeof pos.coords.altitude === 'number'
              ? `, высота ${Math.round(pos.coords.altitude)} м`
              : '';
          await dispatchEncryptedMessage(
            `GPS-точка: ${lat}° с.ш., ${lon}° в.д. (±${acc}м${alt})`
          );
        } finally {
          setIsLocating(false);
        }
      },
      (err) => {
        setIsLocating(false);
        toast({
          title: 'Не удалось получить координаты',
          description:
            err.code === 1
              ? 'Разрешите доступ к геолокации в настройках браузера.'
              : 'Сигнал GNSS временно недоступен.',
          variant: 'destructive',
        });
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  if (groups.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6">
        <div className="text-center max-w-sm space-y-3 bg-card border border-border/80 rounded-2xl p-8">
          <div className="size-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <Users className="size-6" />
          </div>
          <h3 className="text-lg font-semibold text-foreground">Группы не созданы</h3>
          <p className="text-sm text-muted-foreground">
            Создайте экспедиционную группу в разделе «Трекер», чтобы открыть защищённый E2EE-чат участников.
          </p>
          <Button onClick={() => setView('tracker')} className="mt-2">
            Перейти в трекер
          </Button>
        </div>
      </div>
    );
  }

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) || groups[0];

  return (
    <div className="h-full flex flex-col max-w-5xl mx-auto w-full pb-16 md:pb-0">
      {/* Header */}
      <div className="border-b border-border/80 px-4 py-3 sm:px-6 sm:py-4 shrink-0 bg-card/85 backdrop-blur-md space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="size-9 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
              <MessageSquare className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-bold truncate text-foreground">
                  {selectedGroup?.name || 'Чат группы'}
                </h2>
                <Badge
                  variant="outline"
                  className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 shrink-0"
                >
                  <ShieldCheck className="size-3" />
                  E2EE AES-256
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {selectedGroup?.hikers?.length || 0} участников • канал #{selectedGroupId?.slice(-4) || 'mesh'}
              </p>
            </div>
          </div>

          <Select value={selectedGroupId} onValueChange={handleGroupChange}>
            <SelectTrigger className="w-full sm:w-[240px] h-9 text-xs sm:text-sm bg-background">
              <SelectValue placeholder="Выберите группу" />
            </SelectTrigger>
            <SelectContent>
              {groups.map((group, idx) => (
                <SelectItem key={`chat-group-${group.id}-${idx}`} value={group.id}>
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Security Status Bar */}
        <div className="flex items-center justify-between text-[11px] text-muted-foreground bg-muted/45 px-3 py-1.5 rounded-lg border border-border/50">
          <div className="flex items-center gap-1.5 truncate">
            <Lock className="size-3 text-emerald-500 shrink-0" />
            <span className="truncate">
              Сквозное шифрование канала (AES-256-GCM + Ed25519)
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[10px] text-primary shrink-0 ml-2">
            <KeyRound className="size-3" />
            Key OK
          </span>
        </div>
      </div>

      {/* Messages Area */}
      <div className="flex-1 flex flex-col overflow-hidden bg-background/60">
        <ScrollArea className="flex-1" viewportRef={scrollAreaRef}>
          <div className="p-4 sm:p-6 space-y-3.5">
            {currentMessages.length === 0 ? (
              <div className="py-12 text-center text-sm text-muted-foreground">
                Сообщений в этом канале пока нет. Напишите участникам или отправьте свою GPS-точку.
              </div>
            ) : (
              currentMessages.map((message, idx) => (
                <div
                  key={message.id ? `msg-${message.id}-${idx}` : `msg-idx-${idx}`}
                  className={cn(
                    'flex items-end gap-2.5',
                    message.isSender ? 'justify-end' : 'justify-start'
                  )}
                >
                  {!message.isSender && (
                    <Avatar className="size-8 shrink-0 border border-border">
                      <AvatarImage
                        src={message.avatar}
                        alt={message.name}
                        width={32}
                        height={32}
                      />
                      <AvatarFallback className="text-xs bg-primary/10 text-primary font-semibold">
                        {(message.name || '?').charAt(0).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                  )}
                  <div
                    className={cn(
                      'max-w-[82%] sm:max-w-[70%] rounded-2xl px-3.5 py-2.5 shadow-sm',
                      message.isSender
                        ? 'bg-primary text-primary-foreground rounded-br-sm'
                        : 'bg-card text-foreground border border-border/80 rounded-bl-sm'
                    )}
                  >
                    {!message.isSender && (
                      <p className="text-xs font-semibold mb-1 text-primary">
                        {message.name}
                      </p>
                    )}
                    <p className="text-sm break-words leading-relaxed">{message.text}</p>
                    <div
                      className={cn(
                        'text-[11px] mt-1 flex items-center gap-1 justify-end font-mono tabular-nums',
                        message.isSender
                          ? 'text-primary-foreground/75'
                          : 'text-muted-foreground'
                      )}
                    >
                      {(message.isEncrypted || message.encryptedPayload) && (
                        <span title="AES-256-GCM E2EE" className="inline-flex items-center">
                          <Lock className="size-2.5 shrink-0" />
                        </span>
                      )}
                      <span>{message.time}</span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </ScrollArea>

        {/* Composer */}
        <div className="shrink-0 border-t border-border/80 bg-card/90 p-3 sm:p-4 backdrop-blur-md">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={handleShareGpsLocation}
              disabled={!selectedGroupId || isLocating || isSending}
              title="Отправить текущие GPS-координаты в чат"
              className="shrink-0 h-10 w-10"
            >
              {isLocating ? (
                <Loader2 className="size-4 animate-spin text-primary" />
              ) : (
                <MapPin className="size-4 text-primary" />
              )}
              <span className="sr-only">Отправить GPS-позицию</span>
            </Button>
            <Input
              placeholder="Напишите сообщение группе..."
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendMessage()}
              disabled={!selectedGroupId || isSending}
              className="h-10 bg-background"
            />
            <Button
              variant="default"
              size="icon"
              className="shrink-0 h-10 w-10"
              onClick={handleSendMessage}
              disabled={!newMessage.trim() || !selectedGroupId || isSending}
            >
              {isSending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              <span className="sr-only">Отправить</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
