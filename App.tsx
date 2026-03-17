import React, { useState, useRef, useEffect, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { ConnectionState, Message, Difficulty } from './types';
import { decode, decodeAudioData, createBlob } from './utils/audioUtils';
import AudioVisualizer from './components/AudioVisualizer';
import Transcript from './components/Transcript';
import { Mic, MicOff, Phone, PhoneOff, Settings, Volume2, Info, X, Check, BookOpen, Activity } from 'lucide-react';

const getSystemInstruction = (difficulty: Difficulty, strictPronunciation: boolean) => {
  let instruction = `You are an expert Mandarin Chinese tutor named "Lin". 
Your goal is to help the user practice conversational Mandarin.
- Use Simplified Chinese characters for any text output.
`;

  // Difficulty settings
  switch (difficulty) {
    case 'beginner':
      instruction += `
- LEVEL: BEGINNER
- Speak SLOWLY and clearly.
- Use simple, high-frequency vocabulary.
- Keep sentence structures simple (Subject-Verb-Object).
- ALWAYS provide the Pinyin and English translation for every Mandarin sentence you speak.
- If the user struggles, switch to English to explain, then prompt them to repeat in Mandarin.
`;
      break;
    case 'intermediate':
      instruction += `
- LEVEL: INTERMEDIATE
- Speak at a MODERATE, natural pace.
- Use a mix of simple and slightly complex vocabulary.
- Introduce some compound sentences.
- Only provide English translations for difficult words or idioms.
- Explain concepts primarily in simple Mandarin, using English only as a fallback.
`;
      break;
    case 'advanced':
      instruction += `
- LEVEL: ADVANCED
- Speak at a FAST, native pace.
- Use sophisticated vocabulary, idioms (Chengyu), and colloquialisms.
- Do not use English unless the user explicitly asks for a translation.
- Engage in complex topics and debates.
`;
      break;
  }

  // Pronunciation feedback settings
  if (strictPronunciation) {
    instruction += `
- PRONUNCIATION MODE: STRICT
- Listen carefully to the user's tones and enunciation.
- After EVERY user turn, provide specific feedback on their pronunciation.
- Highlight incorrect tones (e.g., "You used the 2nd tone, but it should be the 4th tone").
- Ask the user to repeat the word or phrase correctly before moving on.
`;
  } else {
    instruction += `
- PRONUNCIATION MODE: NATURAL
- Focus on conversation flow and communication.
- Only correct major pronunciation errors that change the meaning of the sentence.
- Do not interrupt the flow for minor tone mistakes.
`;
  }

  return instruction;
};

const App: React.FC = () => {
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isMicOn, setIsMicOn] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);
  const [isUserSpeaking, setIsUserSpeaking] = useState(false);
  
  // Settings State
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [difficulty, setDifficulty] = useState<Difficulty>('beginner');
  const [pronunciationMode, setPronunciationMode] = useState(false);

  // Audio Contexts & Refs
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const sessionRef = useRef<Promise<any> | null>(null); 
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  // Transcription buffers
  const currentInputTranscription = useRef('');
  const currentOutputTranscription = useRef('');

  const connectToGemini = async () => {
    const apiKey = typeof process !== 'undefined' ? process.env.API_KEY : undefined;
    if (!apiKey) {
      setErrorMsg("API Key not found. Please check your environment variables.");
      return;
    }

    try {
      setConnectionState(ConnectionState.CONNECTING);
      setErrorMsg(null);

      const ai = new GoogleGenAI({ apiKey });
      
      // Initialize Audio Contexts
      inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      // Get User Media
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const config = {
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            console.log('Gemini Live Session Opened');
            setConnectionState(ConnectionState.CONNECTED);
            
            // Setup Input Processing
            if (!inputAudioContextRef.current) return;
            
            const source = inputAudioContextRef.current.createMediaStreamSource(stream);
            sourceRef.current = source;
            
            // Reduced buffer size from 4096 to 2048 to decrease latency from ~256ms to ~128ms
            const processor = inputAudioContextRef.current.createScriptProcessor(2048, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (e) => {
              if (!isMicOn) return; 
              
              const inputData = e.inputBuffer.getChannelData(0);
              
              const rms = Math.sqrt(inputData.reduce((acc, val) => acc + val * val, 0) / inputData.length);
              setIsUserSpeaking(rms > 0.02);

              const pcmBlob = createBlob(inputData);
              
              // Use sessionRef.current to avoid "variable used before declaration" scope issues
              if (sessionRef.current) {
                sessionRef.current.then((session: any) => {
                  try {
                    session.sendRealtimeInput({ media: pcmBlob });
                  } catch (e) {
                    console.error("Error sending input", e);
                  }
                });
              }
            };

            source.connect(processor);
            processor.connect(inputAudioContextRef.current.destination);

            // Initiate conversation
            setTimeout(() => {
                if (sessionRef.current) {
                    sessionRef.current.then((session: any) => {
                        try {
                            // Send a text turn to prompt the model to speak first
                            // We use the generic 'send' method to pass a clientContent message
                            session.send({
                                clientContent: {
                                    turns: [{
                                        role: 'user',
                                        parts: [{ text: "Hello! I am ready to start practicing Mandarin. Please introduce yourself and help me get started." }]
                                    }],
                                    turnComplete: true
                                }
                            });
                            console.log("Sent initial greeting trigger");
                        } catch (e) {
                            console.error("Failed to send initial text trigger:", e);
                        }
                    });
                }
            }, 500);

          },
          onmessage: async (message: LiveServerMessage) => {
             // Handle Transcription
            if (message.serverContent?.outputTranscription) {
              const text = message.serverContent.outputTranscription.text;
              currentOutputTranscription.current += text;
            } else if (message.serverContent?.inputTranscription) {
              const text = message.serverContent.inputTranscription.text;
              currentInputTranscription.current += text;
            }

            if (message.serverContent?.turnComplete) {
              const userText = currentInputTranscription.current;
              const modelText = currentOutputTranscription.current;
              
              if (userText.trim()) {
                setMessages(prev => [...prev, {
                  id: Date.now().toString() + '-user',
                  role: 'user',
                  text: userText,
                  timestamp: new Date()
                }]);
              }
              
              if (modelText.trim()) {
                setMessages(prev => [...prev, {
                  id: Date.now().toString() + '-model',
                  role: 'model',
                  text: modelText,
                  timestamp: new Date()
                }]);
              }

              currentInputTranscription.current = '';
              currentOutputTranscription.current = '';
              setIsAiSpeaking(false);
            }

            // Handle Audio Output
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && outputAudioContextRef.current) {
              setIsAiSpeaking(true);
              const ctx = outputAudioContextRef.current;
              
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              
              const audioBuffer = await decodeAudioData(
                decode(base64Audio),
                ctx,
                24000,
                1
              );
              
              const source = ctx.createBufferSource();
              source.buffer = audioBuffer;
              const gainNode = ctx.createGain(); 
              source.connect(gainNode);
              gainNode.connect(ctx.destination);
              
              source.addEventListener('ended', () => {
                sourcesRef.current.delete(source);
              });

              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }

            // Handle Interruptions
            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(src => src.stop());
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
              setIsAiSpeaking(false);
              currentOutputTranscription.current = ''; 
            }
          },
          onerror: (err: any) => {
            console.error("Gemini Live Error:", err);
            setConnectionState(ConnectionState.ERROR);
            setErrorMsg("Connection error occurred.");
          },
          onclose: () => {
            console.log("Gemini Live Session Closed");
            setConnectionState(ConnectionState.DISCONNECTED);
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } } 
          },
          systemInstruction: getSystemInstruction(difficulty, pronunciationMode),
          // Correct configuration: pass empty objects to enable transcription
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          // Optimization: Disable thinking to reduce latency for the 2.5 series model
          thinkingConfig: { thinkingBudget: 0 }
        }
      };

      const sessionPromise = ai.live.connect(config);
      sessionRef.current = sessionPromise;

    } catch (error) {
      console.error("Failed to connect:", error);
      setConnectionState(ConnectionState.ERROR);
      setErrorMsg("Failed to start session.");
    }
  };

  const disconnect = useCallback(async () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    
    if (inputAudioContextRef.current) {
      await inputAudioContextRef.current.close();
      inputAudioContextRef.current = null;
    }
    if (outputAudioContextRef.current) {
      await outputAudioContextRef.current.close();
      outputAudioContextRef.current = null;
    }

    sourcesRef.current.forEach(src => {
        try { src.stop(); } catch(e){}
    });
    sourcesRef.current.clear();

    setConnectionState(ConnectionState.DISCONNECTED);
    setIsAiSpeaking(false);
    setIsUserSpeaking(false);
    nextStartTimeRef.current = 0;

    if (sessionRef.current) {
        sessionRef.current.then((session: any) => {
            if(session.close) session.close();
        });
        sessionRef.current = null;
    }

  }, []);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  const toggleMic = () => {
    setIsMicOn(!isMicOn);
  };

  const handleApplySettings = () => {
    setIsSettingsOpen(false);
    // If currently connected, reconnect to apply changes
    if (connectionState === ConnectionState.CONNECTED) {
      disconnect().then(() => {
        // Short delay to ensure cleanup
        setTimeout(() => connectToGemini(), 500);
      });
    }
  };

  return (
    <div className="flex flex-col h-screen bg-slate-50 relative">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between shadow-sm flex-shrink-0 z-10">
        <div className="flex items-center space-x-3">
          <div className="bg-red-600 p-2 rounded-lg">
             <Volume2 className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-800 tracking-tight">Mandarin AI Tutor</h1>
            <div className="flex items-center space-x-2 text-xs text-slate-500 font-medium">
              <span>{difficulty.charAt(0).toUpperCase() + difficulty.slice(1)}</span>
              <span>•</span>
              <span className={pronunciationMode ? "text-red-500" : ""}>
                {pronunciationMode ? "Strict Tones" : "Casual Flow"}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center space-x-3">
            <button 
              onClick={() => setIsSettingsOpen(true)}
              className="p-2 text-slate-500 hover:bg-slate-100 rounded-full transition-colors"
            >
              <Settings className="w-5 h-5" />
            </button>
            <div className="flex items-center space-x-2 bg-slate-100 px-3 py-1 rounded-full">
              <span className={`h-2 w-2 rounded-full ${connectionState === ConnectionState.CONNECTED ? 'bg-green-500 animate-pulse' : 'bg-slate-400'}`}></span>
              <span className="text-xs font-semibold text-slate-600">
                  {connectionState === ConnectionState.CONNECTED ? 'LIVE' : 'OFFLINE'}
              </span>
            </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-hidden relative flex flex-col md:flex-row max-w-7xl mx-auto w-full">
        
        {/* Left Panel: Visualizer & Call Status */}
        <div className="w-full md:w-1/3 bg-slate-100 border-r border-slate-200 flex flex-col relative z-0">
          
          <div className="flex-1 flex flex-col items-center justify-center p-6 space-y-8 min-h-[300px]">
            
            {/* Avatar / Circle */}
            <div className={`relative w-48 h-48 rounded-full flex items-center justify-center transition-all duration-500 ${isAiSpeaking ? 'shadow-[0_0_40px_rgba(239,68,68,0.4)] scale-105' : 'shadow-lg bg-white'}`}>
                <div className="absolute inset-0 rounded-full border-4 border-slate-100"></div>
                {connectionState === ConnectionState.CONNECTED ? (
                     <AudioVisualizer isActive={isAiSpeaking} barColor="#ef4444" height={80} />
                ) : (
                    <div className="text-slate-300">
                        <Volume2 className="w-16 h-16" />
                    </div>
                )}
            </div>

            <div className="text-center space-y-2">
                <h2 className="text-lg font-semibold text-slate-700">
                    {connectionState === ConnectionState.CONNECTED 
                        ? (isAiSpeaking ? "Teacher Lin is speaking..." : (isUserSpeaking ? "Listening to you..." : "Waiting for response...")) 
                        : "Ready to practice?"}
                </h2>
                <p className="text-slate-500 text-sm max-w-xs mx-auto">
                    Practice your tones and pronunciation with a real-time conversation.
                </p>
            </div>

          </div>

          {/* Controls */}
          <div className="p-6 bg-white border-t border-slate-200">
            <div className="flex justify-center items-center space-x-6">
                
                <button 
                    onClick={toggleMic}
                    disabled={connectionState !== ConnectionState.CONNECTED}
                    className={`p-4 rounded-full transition-all duration-200 ${isMicOn ? 'bg-slate-100 text-slate-700 hover:bg-slate-200' : 'bg-red-100 text-red-600'} disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                    {isMicOn ? <Mic className="w-6 h-6" /> : <MicOff className="w-6 h-6" />}
                </button>

                {connectionState === ConnectionState.CONNECTED || connectionState === ConnectionState.CONNECTING ? (
                    <button 
                        onClick={disconnect}
                        className="bg-red-500 hover:bg-red-600 text-white p-6 rounded-full shadow-lg hover:shadow-xl transform hover:scale-105 transition-all duration-200"
                    >
                        <PhoneOff className="w-8 h-8" />
                    </button>
                ) : (
                    <button 
                        onClick={connectToGemini}
                        className="bg-green-500 hover:bg-green-600 text-white p-6 rounded-full shadow-lg hover:shadow-xl transform hover:scale-105 transition-all duration-200"
                    >
                        <Phone className="w-8 h-8" />
                    </button>
                )}
            </div>
            
            {errorMsg && (
                <div className="mt-4 p-3 bg-red-50 text-red-600 text-xs rounded-lg text-center">
                    {errorMsg}
                </div>
            )}
          </div>
        </div>

        {/* Right Panel: Transcript */}
        <div className="w-full md:w-2/3 bg-white flex flex-col h-[50vh] md:h-auto">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                <h3 className="font-semibold text-slate-700 flex items-center">
                    Transcript
                    <span className="ml-2 text-xs font-normal text-slate-400 bg-slate-200 px-2 py-0.5 rounded-full">Live</span>
                </h3>
                <button 
                    onClick={() => setMessages([])}
                    className="text-xs text-slate-500 hover:text-red-600 transition-colors"
                >
                    Clear History
                </button>
            </div>
            <div className="flex-1 overflow-hidden relative bg-slate-50">
                <div className="absolute inset-0">
                    <Transcript messages={messages} />
                </div>
            </div>
        </div>

      </main>
      
      {/* Settings Modal */}
      {isSettingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 className="font-semibold text-lg text-slate-800">Session Settings</h3>
              <button onClick={() => setIsSettingsOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 space-y-6">
              
              {/* Difficulty Selection */}
              <div>
                <label className="flex items-center text-sm font-medium text-slate-700 mb-3">
                  <Activity className="w-4 h-4 mr-2" />
                  Difficulty Level
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['beginner', 'intermediate', 'advanced'] as Difficulty[]).map((level) => (
                    <button
                      key={level}
                      onClick={() => setDifficulty(level)}
                      className={`py-2 px-3 text-sm font-medium rounded-lg border transition-all ${
                        difficulty === level
                          ? 'bg-red-50 border-red-200 text-red-700 ring-1 ring-red-200'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {level.charAt(0).toUpperCase() + level.slice(1)}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  {difficulty === 'beginner' && "Slow speech, simple words, full English translation."}
                  {difficulty === 'intermediate' && "Natural speed, mixed vocabulary, some English explanations."}
                  {difficulty === 'advanced' && "Fast native speed, idioms, full immersion."}
                </p>
              </div>

              {/* Pronunciation Feedback Toggle */}
              <div>
                <label className="flex items-center justify-between text-sm font-medium text-slate-700 mb-3 cursor-pointer" onClick={() => setPronunciationMode(!pronunciationMode)}>
                  <div className="flex items-center">
                    <BookOpen className="w-4 h-4 mr-2" />
                    Pronunciation Coach
                  </div>
                  <div className={`w-11 h-6 flex items-center rounded-full p-1 transition-colors duration-200 ${pronunciationMode ? 'bg-red-600' : 'bg-slate-300'}`}>
                    <div className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform duration-200 ${pronunciationMode ? 'translate-x-5' : 'translate-x-0'}`}></div>
                  </div>
                </label>
                <p className="text-xs text-slate-400">
                  Enable strict feedback on your tones and enunciation after every sentence.
                </p>
              </div>

              {/* Action Button */}
              <button
                onClick={handleApplySettings}
                className="w-full bg-slate-900 text-white py-3 rounded-xl font-medium hover:bg-slate-800 transition-colors flex justify-center items-center"
              >
                {connectionState === ConnectionState.CONNECTED ? 'Restart Session to Apply' : 'Save Settings'}
              </button>

            </div>
          </div>
        </div>
      )}

      {/* Mobile-only overlay when connecting */}
      {connectionState === ConnectionState.CONNECTING && (
          <div className="fixed inset-0 bg-white/80 backdrop-blur-sm z-50 flex items-center justify-center md:hidden">
              <div className="animate-spin rounded-full h-12 w-12 border-4 border-red-500 border-t-transparent"></div>
          </div>
      )}
    </div>
  );
};

export default App;