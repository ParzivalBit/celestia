
import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { ChatMessage } from '../services/geminiService';

export const useChatPersistence = (
  mode: string,
  externalSessionId?: string | null,
  onSessionCreated?: (id: string) => void,
  partnerId?: string | null
) => {
  const { user, isPremium } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [internalSessionId, setInternalSessionId] = useState<string | null>(null);
  
  // Use a ref for sessionId to access current value in async functions without closure staleness
  const sessionIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  // Sync external session ID changes to ref and internal state
  useEffect(() => {
    if (externalSessionId !== undefined) {
      sessionIdRef.current = externalSessionId;
      setInternalSessionId(externalSessionId);
    }
  }, [externalSessionId]);

  // Track mount status
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!user) {
        setLoading(false);
        return;
    }

    const loadMessages = async () => {
        setLoading(true);

        try {
            // Case 1: External ID provided (History Mode)
            if (externalSessionId) {
                // Load specific session
                sessionIdRef.current = externalSessionId;
                setInternalSessionId(externalSessionId);
                
                const { data: msgs, error } = await supabase
                    .from('messages')
                    .select('role, content, created_at')
                    .eq('session_id', externalSessionId)
                    .order('created_at', { ascending: true });

                if (error) throw error;
                
                if (isMountedRef.current && msgs) {
                    setMessages(msgs.map((m: any) => ({ 
                        role: m.role as 'user' | 'model', 
                        text: m.content 
                    })));
                }
            }
            // Case 2: No External ID (Default/Legacy/Free Mode) -> Find Latest
            else {
                if (isMountedRef.current) setMessages([]); // Clear while loading
                
                // Get today's date in local time YYYY-MM-DD
                const now = new Date();
                const year = now.getFullYear();
                const month = String(now.getMonth() + 1).padStart(2, '0');
                const day = String(now.getDate()).padStart(2, '0');
                const today = `${year}-${month}-${day}`;

                let query = supabase
                    .from('chat_sessions')
                    .select('id')
                    .eq('user_id', user.id)
                    .eq('chart_mode', mode)
                    .eq('session_date', today);
                
                if (partnerId) {
                    query = query.eq('partner_id', partnerId);
                } else {
                    query = query.is('partner_id', null);
                }

                const { data: sessions } = await query
                    .order('last_message_at', { ascending: false })
                    .limit(1);

                if (isMountedRef.current && sessions && sessions.length > 0) {
                    const latestId = sessions[0].id;
                    sessionIdRef.current = latestId;
                    setInternalSessionId(latestId);

                    let messageQuery = supabase
                        .from('messages')
                        .select('role, content, created_at')
                        .eq('session_id', latestId);
                    
                    // Extra safety: FREE users only see messages from today
                    if (!isPremium) {
                         const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                         const startOfTodayISO = startOfToday.toISOString();
                         messageQuery = messageQuery.gte('created_at', startOfTodayISO);
                    }

                    const { data: msgs } = await messageQuery
                        .order('created_at', { ascending: true });
                    
                    if (isMountedRef.current && msgs) {
                        setMessages(msgs.map((m: any) => ({ 
                            role: m.role as 'user' | 'model', 
                            text: m.content 
                        })));
                    }
                } else if (isMountedRef.current) {
                    // No prior session for this mode (or no session for today for free users)
                    sessionIdRef.current = null;
                    setInternalSessionId(null);
                }
            }
        } catch (err) {
            console.error('Error loading chat:', err);
        } finally {
            if (isMountedRef.current) setLoading(false);
        }
    };

    loadMessages();
  }, [user, mode, externalSessionId, isPremium, partnerId]);

  const saveMessage = async (role: 'user' | 'model', text: string) => {
      if (!user) return;
      
      let currentId = sessionIdRef.current;

      // If no session exists, find or create one
      if (!currentId) {
          const now = new Date();
          const year = now.getFullYear();
          const month = String(now.getMonth() + 1).padStart(2, '0');
          const day = String(now.getDate()).padStart(2, '0');
          const today = `${year}-${month}-${day}`;

          console.log('💾 No session ID, searching for existing session...');
          
          // First, try to find existing session for today
          let existingQuery = supabase
              .from('chat_sessions')
              .select('id')
              .eq('user_id', user.id)
              .eq('chart_mode', mode)
              .eq('session_date', today);
          
          if (partnerId) {
              existingQuery = existingQuery.eq('partner_id', partnerId);
          } else {
              existingQuery = existingQuery.is('partner_id', null);
          }
          
          const { data: existingSession } = await existingQuery.maybeSingle();
          
          if (existingSession) {
              console.log('💾 Found existing session:', existingSession.id);
              currentId = existingSession.id;
          } else {
              console.log('💾 No existing session, creating new one...');
              
              const { data: sessionData, error: sessionError } = await supabase
                  .from('chat_sessions')
                  .insert({
                      user_id: user.id,
                      chart_mode: mode,
                      session_date: today,
                      partner_id: partnerId || null,
                      last_message_at: new Date().toISOString()
                  })
                  .select('id')
                  .single();
              
              if (sessionError) {
                  // If error is duplicate (race condition), try to find it again
                  if (sessionError.code === '23505') {
                      console.log('💾 Duplicate detected, retrying find...');
                      let retryQuery = supabase
                          .from('chat_sessions')
                          .select('id')
                          .eq('user_id', user.id)
                          .eq('chart_mode', mode)
                          .eq('session_date', today);
                      
                      if (partnerId) {
                          retryQuery = retryQuery.eq('partner_id', partnerId);
                      } else {
                          retryQuery = retryQuery.is('partner_id', null);
                      }
                      
                      const { data: retrySession } = await retryQuery.maybeSingle();
                      if (retrySession) {
                          console.log('💾 Found session on retry:', retrySession.id);
                          currentId = retrySession.id;
                      }
                  } else {
                      console.error('Error creating session:', sessionError);
                      return;
                  }
              } else if (sessionData) {
                  console.log('💾 Created new session:', sessionData.id);
                  currentId = sessionData.id;
              }
          }

          if (currentId) {
              sessionIdRef.current = currentId;
              setInternalSessionId(currentId);
              onSessionCreated?.(currentId);
          } else {
              console.error('💾 Failed to obtain session ID');
              return;
          }
      } else {
          // Update last_message_at for existing session
          await supabase
             .from('chat_sessions')
             .update({ last_message_at: new Date().toISOString() })
             .eq('id', currentId);
      }

      // Insert message
      const { error: msgError } = await supabase
          .from('messages')
          .insert({
              session_id: currentId,
              role,
              content: text
          });

      if (msgError) console.error('Error saving message:', msgError);
  };

  return { messages, setMessages, saveMessage, loading };
};
