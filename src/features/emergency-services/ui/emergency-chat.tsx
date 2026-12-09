'use client';

import { useState, useRef, useEffect } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/ui/primitives/avatar';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import { Send, Phone, ArrowLeft, AlertTriangle, ShieldAlert } from 'lucide-react';
import { ScrollArea } from '@/shared/ui/primitives/scroll-area';
import { cn } from '@/shared/lib/utils';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/shared/ui/primitives/card';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { TransportManager } from '@/core/transport/transport-manager';

interface EmergencyMessage {
  id: string;
  name: string;
  avatar: string;
  text: string;
  time: string;
  isSender: boolean;
}

const QUICK_EMERGENCY_PRESETS = [
  'Нужна срочная эвакуация',
  'Травма участника в группе',
  'Потеряна видимость / непогода',
  'Укрылись на точке, ждём помощи',
];

const initialMessages: EmergencyMessage[] = [
  {
    id: '1',
    name: 'Диспетчер Treeline SOS',
    avatar: '',
    text: 'Приоритетный аварийный канал открыт. Сообщения ретранслируются спасателям и участникам группы через Mesh и веб-шлюз. При угрозе жизни немедленно вызывайте 112.',
    time: '00:00',
    isSender: false,
  },
];

type EmergencyChatProps = {
  onBack: () => void;
};

export default function EmergencyChat({ onBack }: EmergencyChatProps) {
  const { toast } = useToast();
  const [messagesList, setMessagesList] = useState<EmergencyMessage[]>(initialMessages);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const hydratedRef = useRef(false);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem('emergency_chat_messages');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setMessagesList(parsed);
        }
      } else {
        const nowStr = new Date().toLocaleTimeString('ru-RU', {
          hour: '2-digit',
          minute: '2-digit',
        });
        setMessagesList((prev) =>
          prev.map((m, idx) => (idx === 0 && m.time === '00:00' ? { ...m, time: nowStr } : m))
        );
      }
    } catch {
      // ignore
    } finally {
      hydratedRef.current = true;
    }
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) return;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('emergency_chat_messages', JSON.stringify(messagesList));
      } catch {
        // ignore quota errors
      }
    }
  }, [messagesList]);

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
  }, [messagesList.length]);

  const sendEmergencyText = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || isSending) return;
    setIsSending(true);

    let senderName = 'Вы';
    let senderId = 'user-emergency';
    let senderAvatar = '';
    try {
      const stored = localStorage.getItem('treeline_user_profile');
      if (stored) {
        const parsed = JSON.parse(stored);
        senderName = parsed.displayName || senderName;
        senderId = parsed.userId || parsed.id || senderId;
      }
      senderAvatar = localStorage.getItem('treeline_user_avatar') || '';
    } catch {
      // fallback
    }

    const userMsg: EmergencyMessage = {
      id: `em-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: senderName,
      avatar: senderAvatar,
      text,
      time: new Date().toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      }),
      isSender: true,
    };

    setMessagesList((prev) => [...prev, userMsg]);
    setInputText('');

    try {
      await TransportManager.sendPacket({
        type: 'SOS_ALERT',
        priority: 'EMERGENCY_SOS',
        timestamp: Date.now(),
        payload: {
          senderId,
          senderName,
          timestamp: Date.now(),
          type: 'SOS_SIGNAL',
          message: text,
          status: 'ACTIVE',
          acknowledgedBy: [],
        },
      });

      toast({
        title: 'Экстренное сообщение передано',
        description: 'Сигнал транслирован по каналам Treeline (Mesh/Web).',
      });
    } catch {
      toast({
        title: 'Ошибка отправки',
        description: 'Не удалось передать сообщение в сеть. Попробуйте набрать 112.',
        variant: 'destructive',
      });
    } finally {
      setIsSending(false);
    }
  };

  const handleCall = () => {
    toast({
      title: 'Вызов экстренной службы 112',
      description: 'Инициализация прямого телефонного вызова 112...',
    });
    if (typeof window !== 'undefined') {
      window.location.href = 'tel:112';
    }
  };

  return (
    <div className="flex flex-col h-full p-3 sm:p-4 md:p-6 max-w-4xl mx-auto w-full">
      <Card className="flex flex-col flex-1 bg-card border-destructive/45 shadow-md overflow-hidden">
        <CardHeader className="p-4 border-b border-destructive/25 bg-destructive/10 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={onBack}
              className="text-foreground hover:bg-destructive/15 shrink-0 size-9"
              aria-label="Назад к SOS-панели"
            >
              <ArrowLeft className="size-4" />
            </Button>
            <div className="text-center min-w-0">
              <CardTitle className="text-foreground text-base sm:text-lg truncate flex items-center justify-center gap-1.5">
                <ShieldAlert className="size-4 text-destructive shrink-0" />
                Экстренный канал SOS
              </CardTitle>
              <CardDescription className="text-muted-foreground text-xs truncate">
                Приоритетная ретрансляция Mesh / Web
              </CardDescription>
            </div>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleCall}
              className="h-9 text-xs sm:text-sm px-3 shrink-0 font-bold gap-1.5"
            >
              <Phone className="size-3.5" />
              112
            </Button>
          </div>
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-background/80 border border-destructive/25 text-xs text-muted-foreground">
            <AlertTriangle className="size-3.5 text-destructive shrink-0" />
            <span>
              Для прямой связи с государственными службами спасения используйте кнопку «112».
            </span>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col flex-1 gap-3 p-4 overflow-hidden">
          <ScrollArea className="flex-1 -mr-3 pr-3" viewportRef={scrollAreaRef}>
            <div className="space-y-3.5 pr-2">
              {messagesList.map((message) => (
                <div
                  key={message.id}
                  className={cn(
                    'flex items-end gap-2',
                    message.isSender ? 'justify-end' : 'justify-start'
                  )}
                >
                  {!message.isSender && (
                    <Avatar className="size-8 shrink-0 border border-destructive/30">
                      {message.avatar ? (
                        <AvatarImage src={message.avatar} alt={message.name} />
                      ) : null}
                      <AvatarFallback className="bg-destructive/15 text-destructive text-xs font-bold">
                        SOS
                      </AvatarFallback>
                    </Avatar>
                  )}
                  <div
                    className={cn(
                      'max-w-[80%] rounded-xl px-3.5 py-2.5 text-sm',
                      message.isSender
                        ? 'bg-destructive text-destructive-foreground rounded-br-sm'
                        : 'bg-muted text-foreground rounded-bl-sm border border-border/60'
                    )}
                  >
                    {!message.isSender && (
                      <p className="text-xs font-semibold mb-1 text-destructive">
                        {message.name}
                      </p>
                    )}
                    <p className="break-words leading-relaxed">{message.text}</p>
                    <p
                      className={cn(
                        'text-[11px] mt-1 text-right font-mono tabular-nums',
                        message.isSender
                          ? 'text-destructive-foreground/75'
                          : 'text-muted-foreground'
                      )}
                    >
                      {message.time}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>

          {/* Quick Emergency Preset Buttons */}
          <div className="flex flex-wrap gap-1.5 pt-2 border-t border-border/60">
            {QUICK_EMERGENCY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isSending}
                onClick={() => sendEmergencyText(preset)}
                className="text-[11px] px-2.5 py-1 rounded-md border border-destructive/30 bg-destructive/5 text-foreground hover:bg-destructive/15 transition-colors disabled:opacity-50"
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <Input
              placeholder="Опишите ситуацию и состояние группы..."
              className="bg-background"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  sendEmergencyText(inputText);
                }
              }}
            />
            <Button
              variant="destructive"
              size="icon"
              className="shrink-0"
              onClick={() => sendEmergencyText(inputText)}
              disabled={!inputText.trim() || isSending}
            >
              <Send className="size-4" />
              <span className="sr-only">Отправить</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
