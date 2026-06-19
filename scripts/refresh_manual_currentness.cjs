#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'src', 'i18n');
const MANUAL_FILE = path.join(ROOT, 'src', 'components', 'ManualWorkspace.tsx');
const LANGS = ['en', 'es', 'fr', 'de', 'pt', 'zh', 'ja', 'ko', 'ar', 'hi', 'tr'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function interpolate(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');
}

const manualSource = fs.readFileSync(MANUAL_FILE, 'utf8');
const chapters = [...manualSource.matchAll(/\{\s*id:\s*'([^']+)'[\s\S]*?title:\s*t\('([^']+)',\s*'([^']+)'/g)]
  .map(match => ({
    id: match[1],
    titleKey: match[2],
    defaultTitle: match[3],
    hasOpen: new RegExp(`id:\\s*'${match[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'[\\s\\S]*?nav:\\s*\\{`).test(match[0]),
  }));

if (chapters.length < 60) {
  throw new Error(`Expected the visible manual chapter list, found only ${chapters.length} chapters.`);
}

const localeAdditions = {
  'app.todaysBrief': {
    en: "☀ Today's Brief",
    es: '☀ Resumen de hoy',
    fr: "☀ Brief d'aujourd'hui",
    de: '☀ Heutiges Briefing',
    pt: '☀ Resumo de hoje',
    zh: '☀ 今日简报',
    ja: '☀ 今日のブリーフ',
    ko: '☀ 오늘의 브리핑',
    ar: '☀ موجز اليوم',
    hi: '☀ आज का संक्षेप',
    tr: '☀ Bugünün özeti',
  },
  'app.todaysBriefTitle': {
    en: "Today's Brief - AI-generated summary of your app activity, pending runs, and daily context",
    es: 'Resumen de hoy: actividad, ejecuciones pendientes y contexto diario generado por IA',
    fr: "Brief du jour : résumé IA de l'activité, des exécutions en attente et du contexte",
    de: 'Heutiges Briefing: KI-Zusammenfassung von Aktivität, offenen Läufen und Tageskontext',
    pt: 'Resumo de hoje: atividade, execuções pendentes e contexto diário gerados por IA',
    zh: '今日简报 - AI 生成的应用活动、待处理运行和每日上下文摘要',
    ja: '今日のブリーフ - アプリ活動、保留中の実行、日次コンテキストのAI要約',
    ko: '오늘의 브리핑 - 앱 활동, 대기 중인 실행, 일일 컨텍스트의 AI 요약',
    ar: 'موجز اليوم: ملخص بالذكاء الاصطناعي للنشاط والتشغيلات المعلقة والسياق اليومي',
    hi: 'आज का संक्षेप - ऐप गतिविधि, लंबित रन और दैनिक संदर्भ का AI सारांश',
    tr: 'Bugünün özeti - uygulama etkinliği, bekleyen işler ve günlük bağlamın AI özeti',
  },
  'app.firstRunLocalReady': {
    en: 'More AI found {{count}} usable local AI model(s) and imported anything new. You are ready to use local AI.',
    es: 'More AI encontró {{count}} modelo(s) locales utilizables e importó lo nuevo. Ya puedes usar IA local.',
    fr: 'More AI a trouvé {{count}} modèle(s) IA locaux utilisables et a importé les nouveautés. Vous pouvez utiliser l’IA locale.',
    de: 'More AI hat {{count}} nutzbare lokale KI-Modell(e) gefunden und Neues importiert. Lokale KI ist bereit.',
    pt: 'More AI encontrou {{count}} modelo(s) locais utilizáveis e importou novidades. Você já pode usar IA local.',
    zh: 'More AI 找到 {{count}} 个可用的本地 AI 模型，并已导入新内容。你可以使用本地 AI。',
    ja: 'More AI は使用可能なローカルAIモデルを {{count}} 件見つけ、新しい項目を取り込みました。ローカルAIを使用できます。',
    ko: 'More AI가 사용 가능한 로컬 AI 모델 {{count}}개를 찾고 새 항목을 가져왔습니다. 로컬 AI를 사용할 준비가 되었습니다.',
    ar: 'عثر More AI على {{count}} نموذج AI محلي قابل للاستخدام واستورد أي جديد. يمكنك استخدام AI المحلي الآن.',
    hi: 'More AI ने {{count}} उपयोगी स्थानीय AI मॉडल पाए और नई चीजें आयात कीं। स्थानीय AI उपयोग के लिए तैयार है।',
    tr: 'More AI {{count}} kullanılabilir yerel AI modeli buldu ve yenileri içe aktardı. Yerel AI kullanıma hazır.',
  },
  'app.firstRunNoLocalModel': {
    en: 'No usable local AI model was found. Settings > Local LLM has the Starter Pack setup.',
    es: 'No se encontró ningún modelo local utilizable. Configuración > LLM local contiene el paquete inicial.',
    fr: 'Aucun modèle local utilisable trouvé. Réglages > LLM local contient le pack de démarrage.',
    de: 'Kein nutzbares lokales KI-Modell gefunden. Einstellungen > Lokales LLM enthält das Starterpaket.',
    pt: 'Nenhum modelo local utilizável foi encontrado. Configurações > LLM local contém o pacote inicial.',
    zh: '未找到可用的本地 AI 模型。设置 > 本地 LLM 中提供入门包设置。',
    ja: '使用可能なローカルAIモデルが見つかりません。設定 > ローカルLLM にスターターパックがあります。',
    ko: '사용 가능한 로컬 AI 모델을 찾지 못했습니다. 설정 > 로컬 LLM에 스타터 팩 설정이 있습니다.',
    ar: 'لم يتم العثور على نموذج AI محلي قابل للاستخدام. يحتوي الإعدادات > LLM المحلي على حزمة البدء.',
    hi: 'कोई उपयोगी स्थानीय AI मॉडल नहीं मिला। सेटिंग्स > स्थानीय LLM में स्टार्टर पैक सेटअप है।',
    tr: 'Kullanılabilir yerel AI modeli bulunamadı. Ayarlar > Yerel LLM içinde başlangıç paketi var.',
  },
  'app.firstRunLocalNextAction': {
    en: 'Open Settings > Local LLM to continue.',
    es: 'Abre Configuración > LLM local para continuar.',
    fr: 'Ouvrez Réglages > LLM local pour continuer.',
    de: 'Öffne Einstellungen > Lokales LLM, um fortzufahren.',
    pt: 'Abra Configurações > LLM local para continuar.',
    zh: '打开 设置 > 本地 LLM 继续。',
    ja: '設定 > ローカルLLM を開いて続行します。',
    ko: '설정 > 로컬 LLM을 열어 계속하세요.',
    ar: 'افتح الإعدادات > LLM المحلي للمتابعة.',
    hi: 'जारी रखने के लिए सेटिंग्स > स्थानीय LLM खोलें।',
    tr: 'Devam etmek için Ayarlar > Yerel LLM bölümünü açın.',
  },
  'app.ollamaRestartTitle': {
    en: 'Kill and restart Ollama (clears stale state)',
    es: 'Cerrar y reiniciar Ollama (limpia estado obsoleto)',
    fr: 'Arrêter et redémarrer Ollama (nettoie l’état bloqué)',
    de: 'Ollama beenden und neu starten (bereinigt alten Zustand)',
    pt: 'Encerrar e reiniciar Ollama (limpa estado antigo)',
    zh: '终止并重启 Ollama（清除陈旧状态）',
    ja: 'Ollama を終了して再起動（古い状態を消去）',
    ko: 'Ollama 종료 후 다시 시작(오래된 상태 정리)',
    ar: 'إنهاء Ollama وإعادة تشغيله (يمسح الحالة القديمة)',
    hi: 'Ollama बंद करके फिर शुरू करें (पुरानी स्थिति साफ करता है)',
    tr: 'Ollama’yı kapatıp yeniden başlat (eski durumu temizler)',
  },
  'app.ollamaParallelTitle': {
    en: 'Concurrent model slots - number of Ollama requests that can run in parallel (OLLAMA_NUM_PARALLEL)',
    es: 'Ranuras simultáneas: número de solicitudes Ollama en paralelo (OLLAMA_NUM_PARALLEL)',
    fr: 'Emplacements simultanés : nombre de requêtes Ollama en parallèle (OLLAMA_NUM_PARALLEL)',
    de: 'Parallele Modellplätze: Anzahl gleichzeitiger Ollama-Anfragen (OLLAMA_NUM_PARALLEL)',
    pt: 'Slots simultâneos: número de solicitações Ollama em paralelo (OLLAMA_NUM_PARALLEL)',
    zh: '并发模型槽位 - 可并行运行的 Ollama 请求数 (OLLAMA_NUM_PARALLEL)',
    ja: '同時モデル枠 - 並列実行できるOllamaリクエスト数 (OLLAMA_NUM_PARALLEL)',
    ko: '동시 모델 슬롯 - 병렬 실행 가능한 Ollama 요청 수 (OLLAMA_NUM_PARALLEL)',
    ar: 'خانات النماذج المتزامنة: عدد طلبات Ollama التي تعمل بالتوازي (OLLAMA_NUM_PARALLEL)',
    hi: 'समांतर मॉडल स्लॉट - साथ चल सकने वाले Ollama अनुरोधों की संख्या (OLLAMA_NUM_PARALLEL)',
    tr: 'Eşzamanlı model yuvaları - paralel çalışabilen Ollama istek sayısı (OLLAMA_NUM_PARALLEL)',
  },
  'stream.goLive': {
    en: 'Go Live', es: 'Transmitir', fr: 'Diffuser', de: 'Live gehen', pt: 'Entrar ao vivo',
    zh: '上线', ja: 'ライブ開始', ko: '라이브 시작', ar: 'ابدأ البث', hi: 'लाइव जाएँ', tr: 'Canlı yayına geç',
  },
  'stream.goLiveTitle': {
    en: 'Go Live - start a live RTMP stream to YouTube, Twitch, or another configured platform',
    es: 'Inicia una transmisión RTMP a YouTube, Twitch u otra plataforma configurada',
    fr: 'Démarrer un flux RTMP vers YouTube, Twitch ou une autre plateforme configurée',
    de: 'Starte einen RTMP-Livestream zu YouTube, Twitch oder einer konfigurierten Plattform',
    pt: 'Inicia uma transmissão RTMP para YouTube, Twitch ou outra plataforma configurada',
    zh: '上线 - 启动到 YouTube、Twitch 或其他已配置平台的 RTMP 直播',
    ja: 'ライブ開始 - YouTube、Twitch、または設定済みプラットフォームへRTMP配信',
    ko: '라이브 시작 - YouTube, Twitch 또는 구성된 플랫폼으로 RTMP 스트림 시작',
    ar: 'ابدأ بث RTMP إلى YouTube أو Twitch أو منصة مهيأة',
    hi: 'लाइव जाएँ - YouTube, Twitch या कॉन्फ़िगर किए गए प्लेटफ़ॉर्म पर RTMP स्ट्रीम शुरू करें',
    tr: 'Canlı yayına geç - YouTube, Twitch veya yapılandırılmış platforma RTMP yayını başlat',
  },
  'stream.record': {
    en: 'Record', es: 'Grabar', fr: 'Enregistrer', de: 'Aufnehmen', pt: 'Gravar',
    zh: '录制', ja: '録画', ko: '녹화', ar: 'تسجيل', hi: 'रिकॉर्ड', tr: 'Kaydet',
  },
  'stream.recordTitle': {
    en: 'Record - capture this session as a screen recording (MP4). Saved to your chosen location.',
    es: 'Grabar: captura esta sesión como MP4 en la ubicación elegida.',
    fr: 'Enregistrer : capture cette session en MP4 à l’emplacement choisi.',
    de: 'Aufnehmen: Sitzung als MP4 am gewählten Ort speichern.',
    pt: 'Gravar: captura esta sessão como MP4 no local escolhido.',
    zh: '录制 - 将当前会话保存为 MP4 屏幕录制，保存到你选择的位置。',
    ja: '録画 - このセッションをMP4画面録画として選択した場所に保存します。',
    ko: '녹화 - 이 세션을 MP4 화면 녹화로 선택한 위치에 저장합니다.',
    ar: 'تسجيل: احفظ هذه الجلسة كتسجيل شاشة MP4 في الموقع الذي تختاره.',
    hi: 'रिकॉर्ड - इस सत्र को MP4 स्क्रीन रिकॉर्डिंग के रूप में चुनी जगह पर सहेजें।',
    tr: 'Kaydet - bu oturumu seçtiğin konuma MP4 ekran kaydı olarak kaydeder.',
  },
  'stream.unmuteMic': { en: 'Unmute Mic', es: 'Activar micrófono', fr: 'Réactiver le micro', de: 'Mikro aktivieren', pt: 'Ativar microfone', zh: '取消麦克风静音', ja: 'マイクをオン', ko: '마이크 음소거 해제', ar: 'إلغاء كتم الميكروفون', hi: 'माइक चालू करें', tr: 'Mikrofonu aç' },
  'stream.muteMic': { en: 'Mute Mic', es: 'Silenciar micrófono', fr: 'Couper le micro', de: 'Mikro stummschalten', pt: 'Silenciar microfone', zh: '麦克风静音', ja: 'マイクをミュート', ko: '마이크 음소거', ar: 'كتم الميكروفون', hi: 'माइक म्यूट करें', tr: 'Mikrofonu sustur' },
  'stream.endStream': { en: 'End Stream', es: 'Finalizar transmisión', fr: 'Terminer le flux', de: 'Stream beenden', pt: 'Encerrar transmissão', zh: '结束直播', ja: '配信終了', ko: '스트림 종료', ar: 'إنهاء البث', hi: 'स्ट्रीम समाप्त करें', tr: 'Yayını bitir' },
  'stream.stopRec': { en: 'Stop REC', es: 'Detener REC', fr: 'Arrêter REC', de: 'REC stoppen', pt: 'Parar REC', zh: '停止录制', ja: '録画停止', ko: '녹화 중지', ar: 'إيقاف التسجيل', hi: 'रिकॉर्डिंग रोकें', tr: 'Kaydı durdur' },
  'stream.recordingSaved': { en: 'Recording saved:', es: 'Grabación guardada:', fr: 'Enregistrement sauvegardé :', de: 'Aufnahme gespeichert:', pt: 'Gravação salva:', zh: '录制已保存：', ja: '録画を保存しました:', ko: '녹화 저장됨:', ar: 'تم حفظ التسجيل:', hi: 'रिकॉर्डिंग सहेजी गई:', tr: 'Kayıt kaydedildi:' },
  'stream.startStream': { en: 'Start Stream', es: 'Iniciar transmisión', fr: 'Démarrer le flux', de: 'Stream starten', pt: 'Iniciar transmissão', zh: '开始直播', ja: '配信を開始', ko: '스트림 시작', ar: 'بدء البث', hi: 'स्ट्रीम शुरू करें', tr: 'Yayını başlat' },
  'stream.noPlatforms': {
    en: 'No platforms configured. Go to Settings > P2P to add a stream key.',
    es: 'No hay plataformas configuradas. Ve a Configuración > P2P para añadir una clave.',
    fr: 'Aucune plateforme configurée. Allez dans Réglages > P2P pour ajouter une clé.',
    de: 'Keine Plattform konfiguriert. Öffne Einstellungen > P2P, um einen Stream-Schlüssel hinzuzufügen.',
    pt: 'Nenhuma plataforma configurada. Vá para Configurações > P2P para adicionar uma chave.',
    zh: '未配置平台。前往 设置 > P2P 添加直播密钥。',
    ja: 'プラットフォーム未設定。設定 > P2P でストリームキーを追加してください。',
    ko: '구성된 플랫폼이 없습니다. 설정 > P2P에서 스트림 키를 추가하세요.',
    ar: 'لا توجد منصات مهيأة. انتقل إلى الإعدادات > P2P لإضافة مفتاح بث.',
    hi: 'कोई प्लेटफ़ॉर्म कॉन्फ़िगर नहीं है। स्ट्रीम कुंजी जोड़ने के लिए सेटिंग्स > P2P पर जाएँ।',
    tr: 'Platform yapılandırılmamış. Yayın anahtarı eklemek için Ayarlar > P2P bölümüne git.',
  },
  'manualpanel.title': {
    en: 'Manual Expert Agent', es: 'Agente experto del manual', fr: 'Agent expert du manuel', de: 'Handbuch-Experte', pt: 'Agente especialista do manual',
    zh: '手册专家代理', ja: 'マニュアル専門エージェント', ko: '매뉴얼 전문가 에이전트', ar: 'وكيل خبير الدليل', hi: 'मैनुअल विशेषज्ञ एजेंट', tr: 'Kılavuz uzman ajanı',
  },
  'manualpanel.subtitle': {
    en: 'Context-aware troubleshooting & setup',
    es: 'Diagnóstico y configuración con contexto',
    fr: 'Dépannage et configuration sensibles au contexte',
    de: 'Kontextbewusste Fehlerbehebung und Einrichtung',
    pt: 'Solução de problemas e configuração com contexto',
    zh: '上下文感知的故障排除和设置',
    ja: '状況に応じたトラブルシューティングと設定',
    ko: '컨텍스트 인식 문제 해결 및 설정',
    ar: 'استكشاف أخطاء وإعداد حسب السياق',
    hi: 'संदर्भ-सचेत समस्या निवारण और सेटअप',
    tr: 'Bağlam duyarlı sorun giderme ve kurulum',
  },
  'manualpanel.empty': {
    en: 'Ask me anything about More AI. I can read the manual and check your current UI state.',
    es: 'Pregúntame cualquier cosa sobre More AI. Puedo leer el manual y revisar tu pantalla actual.',
    fr: 'Posez-moi une question sur More AI. Je peux lire le manuel et vérifier l’écran actuel.',
    de: 'Frag mich alles zu More AI. Ich kann das Handbuch lesen und den aktuellen Bildschirm prüfen.',
    pt: 'Pergunte qualquer coisa sobre More AI. Posso ler o manual e verificar a tela atual.',
    zh: '可以询问我任何关于 More AI 的问题。我能读取手册并检查当前界面状态。',
    ja: 'More AIについて何でも聞いてください。マニュアルと現在のUI状態を確認できます。',
    ko: 'More AI에 대해 무엇이든 물어보세요. 매뉴얼과 현재 UI 상태를 확인할 수 있습니다.',
    ar: 'اسألني أي شيء عن More AI. يمكنني قراءة الدليل وفحص حالة الواجهة الحالية.',
    hi: 'More AI के बारे में कुछ भी पूछें। मैं मैनुअल पढ़ सकता हूँ और वर्तमान UI स्थिति देख सकता हूँ।',
    tr: 'More AI hakkında her şeyi sor. Kılavuzu okuyabilir ve geçerli arayüz durumunu kontrol edebilirim.',
  },
  'manualpanel.greeting': {
    en: "I'm the Manual Agent. I'm here if you have questions about this screen.",
    es: 'Soy el agente del manual. Estoy aquí si tienes preguntas sobre esta pantalla.',
    fr: 'Je suis l’agent du manuel. Je suis là si vous avez des questions sur cet écran.',
    de: 'Ich bin der Handbuch-Agent. Ich helfe bei Fragen zu diesem Bildschirm.',
    pt: 'Sou o agente do manual. Estou aqui se você tiver perguntas sobre esta tela.',
    zh: '我是手册代理。如果你对当前屏幕有问题，我可以帮助你。',
    ja: '私はマニュアルエージェントです。この画面について質問があればお手伝いします。',
    ko: '저는 매뉴얼 에이전트입니다. 이 화면에 대한 질문이 있으면 도와드릴게요.',
    ar: 'أنا وكيل الدليل. أنا هنا إذا كانت لديك أسئلة حول هذه الشاشة.',
    hi: 'मैं मैनुअल एजेंट हूँ। इस स्क्रीन के बारे में प्रश्न हों तो मैं मदद करूँगा।',
    tr: 'Ben Kılavuz Ajanıyım. Bu ekran hakkında soruların varsa buradayım.',
  },
  'manualpanel.inputPlaceholder': {
    en: 'e.g., Can More AI do X? or How do I fix...',
    es: 'p. ej., ¿More AI puede hacer X? o ¿Cómo arreglo...?',
    fr: 'ex. More AI peut-il faire X ? ou Comment corriger...',
    de: 'z. B. Kann More AI X? oder Wie behebe ich...',
    pt: 'ex.: More AI pode fazer X? ou Como corrijo...',
    zh: '例如：More AI 能做 X 吗？或 我该如何修复...',
    ja: '例: More AIでXはできますか？ または 修正方法は...',
    ko: '예: More AI가 X를 할 수 있나요? 또는 어떻게 고치나요...',
    ar: 'مثال: هل يستطيع More AI فعل X؟ أو كيف أصلح...',
    hi: 'उदा., क्या More AI X कर सकता है? या मैं कैसे ठीक करूँ...',
    tr: 'örn. More AI X yapabilir mi? veya Nasıl düzeltirim...',
  },
  'manualpanel.send': { en: 'Send', es: 'Enviar', fr: 'Envoyer', de: 'Senden', pt: 'Enviar', zh: '发送', ja: '送信', ko: '보내기', ar: 'إرسال', hi: 'भेजें', tr: 'Gönder' },
  'manualpanel.execute': { en: 'Execute', es: 'Ejecutar', fr: 'Exécuter', de: 'Ausführen', pt: 'Executar', zh: '执行', ja: '実行', ko: '실행', ar: 'تنفيذ', hi: 'चलाएँ', tr: 'Çalıştır' },
  'manualpanel.error': {
    en: 'Error communicating with manual agent: {{error}}',
    es: 'Error al comunicarse con el agente del manual: {{error}}',
    fr: 'Erreur de communication avec l’agent du manuel : {{error}}',
    de: 'Fehler bei der Kommunikation mit dem Handbuch-Agenten: {{error}}',
    pt: 'Erro ao comunicar com o agente do manual: {{error}}',
    zh: '与手册代理通信出错：{{error}}',
    ja: 'マニュアルエージェントとの通信エラー: {{error}}',
    ko: '매뉴얼 에이전트와 통신 오류: {{error}}',
    ar: 'خطأ في التواصل مع وكيل الدليل: {{error}}',
    hi: 'मैनुअल एजेंट से संचार में त्रुटि: {{error}}',
    tr: 'Kılavuz ajanıyla iletişim hatası: {{error}}',
  },
  'manualpanel.openTabUnavailable': {
    en: "Cannot open tab '{{tab}}': feature unavailable.",
    es: "No se puede abrir la pestaña '{{tab}}': función no disponible.",
    fr: "Impossible d’ouvrir l’onglet '{{tab}}' : fonction indisponible.",
    de: "Tab '{{tab}}' kann nicht geöffnet werden: Funktion nicht verfügbar.",
    pt: "Não é possível abrir a aba '{{tab}}': recurso indisponível.",
    zh: "无法打开“{{tab}}”标签：功能不可用。",
    ja: "'{{tab}}' タブを開けません: 機能は利用できません。",
    ko: "'{{tab}}' 탭을 열 수 없습니다: 기능을 사용할 수 없습니다.",
    ar: "لا يمكن فتح التبويب '{{tab}}': الميزة غير متاحة.",
    hi: "'{{tab}}' टैब नहीं खुल सकता: सुविधा उपलब्ध नहीं है।",
    tr: "'{{tab}}' sekmesi açılamıyor: özellik kullanılamıyor.",
  },
  'manualpanel.pipelineUnavailable': {
    en: 'Agent initiated BUILD_PIPELINE payload: {{payload}} (Pipeline builder is currently unavailable)',
    es: 'El agente inició BUILD_PIPELINE: {{payload}} (el constructor de pipelines no está disponible)',
    fr: 'L’agent a lancé BUILD_PIPELINE : {{payload}} (le générateur de pipelines est indisponible)',
    de: 'Agent startete BUILD_PIPELINE: {{payload}} (Pipeline-Builder ist derzeit nicht verfügbar)',
    pt: 'O agente iniciou BUILD_PIPELINE: {{payload}} (o construtor de pipelines está indisponível)',
    zh: '代理发起了 BUILD_PIPELINE 载荷：{{payload}}（管道构建器当前不可用）',
    ja: 'エージェントが BUILD_PIPELINE を開始: {{payload}}（パイプラインビルダーは現在利用できません）',
    ko: '에이전트가 BUILD_PIPELINE 페이로드를 시작했습니다: {{payload}} (파이프라인 빌더를 사용할 수 없음)',
    ar: 'بدأ الوكيل حمولة BUILD_PIPELINE: {{payload}} (منشئ خطوط العمل غير متاح حالياً)',
    hi: 'एजेंट ने BUILD_PIPELINE payload शुरू किया: {{payload}} (पाइपलाइन बिल्डर अभी उपलब्ध नहीं है)',
    tr: 'Ajan BUILD_PIPELINE yükünü başlattı: {{payload}} (Pipeline oluşturucu şu anda kullanılamıyor)',
  },
  'manualpanel.runPipeline': {
    en: 'Agent initiated RUN_PIPELINE payload: {{payload}}',
    es: 'El agente inició RUN_PIPELINE: {{payload}}',
    fr: 'L’agent a lancé RUN_PIPELINE : {{payload}}',
    de: 'Agent startete RUN_PIPELINE: {{payload}}',
    pt: 'O agente iniciou RUN_PIPELINE: {{payload}}',
    zh: '代理发起了 RUN_PIPELINE 载荷：{{payload}}',
    ja: 'エージェントが RUN_PIPELINE を開始: {{payload}}',
    ko: '에이전트가 RUN_PIPELINE 페이로드를 시작했습니다: {{payload}}',
    ar: 'بدأ الوكيل حمولة RUN_PIPELINE: {{payload}}',
    hi: 'एजेंट ने RUN_PIPELINE payload शुरू किया: {{payload}}',
    tr: 'Ajan RUN_PIPELINE yükünü başlattı: {{payload}}',
  },
  'idews.conductorFileRemove': {
    en: 'Remove',
    es: 'Quitar',
    fr: 'Retirer',
    de: 'Entfernen',
    pt: 'Remover',
    zh: '移除',
    ja: '削除',
    ko: '제거',
    ar: 'إزالة',
    hi: 'हटाएँ',
    tr: 'Kaldır',
  },
  'idews.conductorFileRemoveTitle': {
    en: 'Remove from Conductor Files',
    es: 'Quitar de Archivos del Conductor',
    fr: 'Retirer des fichiers du conducteur',
    de: 'Aus Conductor-Dateien entfernen',
    pt: 'Remover dos arquivos do Condutor',
    zh: '从指挥文件中移除',
    ja: 'Conductor ファイルから削除',
    ko: 'Conductor 파일에서 제거',
    ar: 'إزالة من ملفات الموصل',
    hi: 'Conductor फ़ाइलों से हटाएँ',
    tr: 'Conductor Dosyalarından kaldır',
  },
  'idews.conductorFileDelete': {
    en: 'Delete',
    es: 'Eliminar',
    fr: 'Supprimer',
    de: 'Löschen',
    pt: 'Excluir',
    zh: '删除',
    ja: '完全削除',
    ko: '삭제',
    ar: 'حذف',
    hi: 'मिटाएँ',
    tr: 'Sil',
  },
  'idews.conductorFileDeleteTitle': {
    en: 'Delete saved Conductor file from disk',
    es: 'Eliminar del disco el archivo guardado del Conductor',
    fr: 'Supprimer du disque le fichier conducteur enregistré',
    de: 'Gespeicherte Conductor-Datei von der Festplatte löschen',
    pt: 'Excluir do disco o arquivo salvo do Condutor',
    zh: '从磁盘删除已保存的指挥文件',
    ja: '保存済み Conductor ファイルをディスクから削除',
    ko: '저장된 Conductor 파일을 디스크에서 삭제',
    ar: 'حذف ملف الموصل المحفوظ من القرص',
    hi: 'सहेजी गई Conductor फ़ाइल को डिस्क से मिटाएँ',
    tr: 'Kaydedilen Conductor dosyasını diskten sil',
  },
  'idews.conductorFileDeleteConfirm': {
    en: 'Delete this Conductor file from disk?',
    es: '¿Eliminar este archivo del Conductor del disco?',
    fr: 'Supprimer ce fichier conducteur du disque ?',
    de: 'Diese Conductor-Datei von der Festplatte löschen?',
    pt: 'Excluir este arquivo do Condutor do disco?',
    zh: '要从磁盘删除此指挥文件吗？',
    ja: 'この Conductor ファイルをディスクから削除しますか？',
    ko: '이 Conductor 파일을 디스크에서 삭제할까요?',
    ar: 'هل تريد حذف ملف الموصل هذا من القرص؟',
    hi: 'इस Conductor फ़ाइल को डिस्क से मिटाएँ?',
    tr: 'Bu Conductor dosyası diskten silinsin mi?',
  },
  'idews.conductorFileDeleteWarning': {
    en: 'This removes it from Conductor Files and deletes the saved document. This cannot be undone.',
    es: 'Esto lo quita de Archivos del Conductor y elimina el documento guardado. No se puede deshacer.',
    fr: 'Cela le retire des fichiers du conducteur et supprime le document enregistré. Cette action est irréversible.',
    de: 'Dies entfernt sie aus den Conductor-Dateien und löscht das gespeicherte Dokument. Das kann nicht rückgängig gemacht werden.',
    pt: 'Isso remove dos arquivos do Condutor e exclui o documento salvo. Não é possível desfazer.',
    zh: '这会将其从指挥文件中移除并删除已保存的文档。此操作无法撤销。',
    ja: 'Conductor ファイルから外し、保存済みドキュメントを削除します。元に戻せません。',
    ko: 'Conductor 파일에서 제거하고 저장된 문서를 삭제합니다. 되돌릴 수 없습니다.',
    ar: 'سيؤدي هذا إلى إزالته من ملفات الموصل وحذف المستند المحفوظ. لا يمكن التراجع عن ذلك.',
    hi: 'यह इसे Conductor फ़ाइलों से हटाकर सहेजे गए दस्तावेज़ को मिटा देगा। इसे पूर्ववत नहीं किया जा सकता।',
    tr: 'Bu işlem dosyayı Conductor Dosyalarından kaldırır ve kaydedilen belgeyi siler. Geri alınamaz.',
  },
  'idews.conductorFileDeleteFailed': {
    en: 'Delete failed. Remove it from Conductor Files instead if you only want to stop injecting it.',
    es: 'No se pudo eliminar. Si solo quieres dejar de inyectarlo, quítalo de Archivos del Conductor.',
    fr: 'La suppression a échoué. Retirez-le plutôt des fichiers du conducteur si vous voulez seulement arrêter son injection.',
    de: 'Löschen fehlgeschlagen. Entferne sie stattdessen aus den Conductor-Dateien, wenn du nur die Injektion stoppen möchtest.',
    pt: 'Falha ao excluir. Remova dos arquivos do Condutor se você só quiser parar de injetá-lo.',
    zh: '删除失败。如果只是想停止注入，请改为从指挥文件中移除。',
    ja: '削除に失敗しました。注入を止めたいだけなら Conductor ファイルから削除してください。',
    ko: '삭제에 실패했습니다. 주입만 중지하려면 Conductor 파일에서 제거하세요.',
    ar: 'فشل الحذف. أزله من ملفات الموصل فقط إذا كنت تريد إيقاف حقنه.',
    hi: 'मिटाना विफल रहा। यदि केवल इसका इंजेक्शन रोकना है तो इसे Conductor फ़ाइलों से हटाएँ।',
    tr: 'Silme başarısız oldu. Yalnızca eklenmesini durdurmak istiyorsan Conductor Dosyalarından kaldır.',
  },
};

const englishPurpose = {
  welcome: 'is the orientation page for the current More AI desktop app: local-first AI orchestration, local model setup, optional cloud/API routes, and the main navigation surfaces.',
  dugbee: 'explains the DugBee voice/avatar layer, the top command box, Talk To model selection, speech replies, and how DugBee differs from the selected model.',
  coe: 'explains the Cognitive Operating Environment layer that adds screen awareness, permissions, memory, routing, and interruption controls across the app.',
  manual: 'covers this searchable in-app documentation surface, the sidebar search, the Open buttons, print behavior, language switching, and the Manual Agent panel.',
  chat: 'covers the multi-model chat surface where local, API, catalog, bridge, and peer models can answer side by side.',
  ai: 'covers the AI Registry and provider/model setup flow used to enable models for Chat, COE, swarm, and creative workspaces.',
  'local-models': 'covers Ollama and local runtime readiness: starting the local server, importing detected models, downloading models, and keeping work private.',
  'online-models': 'covers API and cloud model routes. Use it when you want OpenAI-compatible providers, OpenRouter, Gemini, Anthropic, Groq, DeepSeek, or other configured services.',
  catalog: 'covers the model catalog surface for comparing available model routes, capabilities, prices, and install/import actions.',
  openrouter: 'covers the OpenRouter catalog workspace for syncing OpenRouter models and adding selected routes into the local registry.',
  downloader: 'covers local model and asset download flows in Settings > Local LLM, including Ollama and HuggingFace-backed model assets.',
  'hf-token': 'covers HuggingFace access-token setup for gated downloads and license-required model assets.',
  music: 'covers the current music workspace and future MoreAISynth direction: prompts, model readiness, local audio generation, and export/recovery expectations.',
  voice: 'covers speech, voice, TTS, voice-changing, and audio utilities that are available through the Voice workspace and DugBee voice settings.',
  'voice-extract': 'covers vocal/stem extraction workflows for separating vocals, instruments, and source audio tracks when the required local tools are configured.',
  'voice-clone': 'covers RVC-style voice cloning and voice-profile workflows, including consent, source material, and local model/runtime expectations.',
  'voice-sfx': 'covers voice changer and sound-effect controls for applying real-time or generated voice effects.',
  editor: 'covers the video editor workspace for importing recordings, reviewing session media, transcription, publishing preparation, and export actions.',
  piceditor: 'covers the picture editor workspace for loading images, cropping, resizing, adding text/adjustments, choosing presets, and exporting assets.',
  doccreator: 'covers Doc Creator for generated documents, diagrams, instructions, schematic-style artifacts, and profile-protected document settings.',
  'doc-extractor': 'covers document extraction from PDFs, Word files, spreadsheets, and structured document workflows.',
  ide: 'covers the AI code editor, file explorer, Monaco editor, selected models, agent controls, and COE-aware code assistance.',
  'agent-loop': 'covers coding-agent loop behavior, Conductor mode, interrupt controls, checkpoints, and safe continuation after direction changes.',
  'central-brain': 'covers the central context layer used by the IDE and agent surfaces to understand active files, diagnostics, selected models, and recent work.',
  skills: 'covers the AI Skill Builder for designing, validating, compiling, and registering reusable skill packages.',
  orchestra: 'covers sequential role-based work where specialized agents such as researcher, writer, critic, and editor work through a task in order.',
  swarm: 'covers parallel swarm work, branch roles, verifier/conductor behavior, local/full swarm launchers, and result synthesis.',
  'execution-intel': 'covers execution traces, confidence signals, diagnostics, contracts, optimizer proposals, and work-quality telemetry.',
  scheduler: 'covers scheduled workflows, approvals, run history, budget limits, and calendar/status review.',
  multiapp: 'covers governed multi-step pipelines that combine internal AI workers with external applications and repeatable run history.',
  'folder-watchers': 'covers watched folders that trigger pipelines or logging when files appear in inbox directories.',
  playbooks: 'covers YAML playbooks, DAG-style workflows, validation, run history, and optimization of repeatable tasks.',
  'unified-agent': 'covers the unified agent surface for task-oriented agent actions and navigation into specialized workspaces.',
  webagent: 'covers the Web Agent browser task surface for evidence-based browsing, proof logs, extracted text, and governed web actions.',
  growth: 'covers content and growth workflows for SEO, social posts, newsletters, repurposing, and related pipeline output.',
  knowledge: 'covers local knowledge-base indexing, semantic search, RAG-style answers, citations, and document-library maintenance.',
  translation: 'covers offline/local translation, language packs, text/document translation, and privacy expectations.',
  webview: 'covers AI WebView, the shared browser-like surface where COE and the user can inspect visible page context together.',
  p2p: 'covers P2P collaboration, human chat, agent chat, signaling status, WAN/NAT notes, peer resources, and shared workspace behavior.',
  'p2p-bridge': 'covers the P2P bridge layer: signaling, WebRTC/Nostr relay status, peer connections, and collaboration reachability.',
  colosseum: 'covers AI Colosseum model games, tournaments, participant roles, identity boundaries, and result review.',
  'role-badges': 'covers role-badge certification earned through evaluated model behavior and Colosseum-style tasks.',
  adversary: 'covers adversarial and red-team surfaces used to test prompts, workflows, policies, and safety assumptions.',
  'red-team-swarm': 'covers autonomous red-team swarms and security-style probes against execution policies and prompts.',
  briefing: 'covers Today’s Brief and Morning Briefing summaries for recent activity, pending work, local model state, and daily context.',
  'morning-briefing': 'covers Today’s Brief and Morning Briefing summaries for recent activity, pending work, local model state, and daily context.',
  journal: 'covers the decision journal and timeline for reviewing choices, runs, notes, and traceable work history.',
  metrics: 'covers usage, token, latency, cost, model-performance, and run telemetry.',
  'savings-meter': 'covers the header Savings Meter, Proof button, work ledger, and how local/API work is valued for reporting.',
  agents: 'covers the agents/API hub where model routes, API connections, and agent-oriented integrations are managed.',
  'external-apps': 'covers external app registration for CLI tools and desktop applications used in governed workflows.',
  bridge: 'covers bridge nodes and OpenAI-compatible relays for exposing local or remote model routes to other machines/tools.',
  mcp: 'covers Model Context Protocol server connections, tool discovery, tool calling, and workflow integration.',
  settings: 'covers the Settings workspace, including Local LLM, services, performance, governance, profile, and diagnostics sections.',
  'dev-context': 'covers developer context and project profile information used to help code and agent surfaces understand your workspace.',
  workflow: 'covers workflow-builder concepts, task routing preferences, DAG-style execution, and reusable pipeline setup.',
  'resource-mgr': 'covers local resource and VRAM awareness, queueing, local-server status, and model-slot controls.',
  governance: 'covers data-boundary rules, trust policies, permissions, and safety controls that govern model/tool behavior.',
  'enterprise-trust': 'covers enterprise trust concepts: auditability, policy review, compliance-oriented evidence, and governance records.',
  verification: 'covers verification and fact-checking patterns used to reduce hallucinations and validate outputs.',
  'provider-matrix': 'covers provider health, capability, route, and account diagnostics surfaced around model selection.',
  'email-rep': 'covers email reputation checks, DMARC/SPF/DKIM visibility, DNS history, and deliverability diagnostics.',
  'ollama-status': 'covers the global local-server controls: start/stop/restart Ollama, concurrent slots, status dots, and stale-process recovery.',
  'policy-engine': 'covers the agent command policy engine, allow/deny decisions, execution profiles, and audit expectations.',
  'token-negotiation': 'covers soft token budgets, extension approval, rollback/continue choices, and transparent cost/time estimates.',
  'audit-chain': 'covers cryptographic audit chains and tamper-evident records for important actions.',
  'neg-autonomy': 'covers negotiated autonomy: approval, modification, and bounded agent execution rather than silent autonomous work.',
  'resizable-panels': 'covers draggable panels and saved layout widths across supported workspaces.',
  'nav-wrapping': 'covers adaptive navigation, category tabs, wrapped header rows, and small-window behavior.',
  'debug-context': 'covers debug context, diagnostics capture, error summaries, and attaching context to model questions.',
  troubleshooting: 'covers common recovery paths: refresh, restart UI, local-server restart, model setup, logs, and diagnostics export.',
};

const packs = {
  en: {
    current: 'Current build reality',
    use: 'How to use it',
    check: 'What to verify',
    privacy: 'Privacy and recovery',
    scenario: 'Working scenario',
    coeText: 'COE, DugBee, and Talk To have separate jobs. DugBee is the voice and interface, COE is the screen-aware operating environment with permissions and memory, and Talk To or COE Brain chooses the reasoning model.',
    genericIntro: '<strong>{{title}}</strong> is part of the current More AI build. This chapter was refreshed against the visible application surfaces, navigation, and controls rather than older roadmap text.',
    use1: 'Open this surface from the navigation or the Manual Open button when one is shown.',
    use2: 'Use the visible controls on the live page as the source of truth; labels in this Manual intentionally match the current UI wherever possible.',
    use3: 'If the page depends on local models or services, check Local LLM, provider keys, and the top status banners before starting work.',
    verify1: 'Confirm the page opens, the primary buttons are visible, long labels wrap, and status messages make sense in the selected language.',
    privacyText: 'More AI is local-first. Local model, document, and workspace data stay on this machine unless you explicitly configure an API provider, bridge, P2P peer, web action, or external app.',
    scenarioText: 'Use the chapter search, jump to the live workspace, run the smallest safe action, and return here if the surface reports an error or missing setup.',
  },
  es: {
    current: 'Estado actual',
    use: 'Cómo usarlo',
    check: 'Qué verificar',
    privacy: 'Privacidad y recuperación',
    scenario: 'Escenario de trabajo',
    coeText: 'COE, DugBee y Talk To tienen funciones distintas. DugBee es la voz y la interfaz, COE es el entorno operativo con conciencia de pantalla, permisos y memoria, y Talk To o COE Brain elige el modelo de razonamiento.',
    genericIntro: '<strong>{{title}}</strong> forma parte de la versión actual de More AI. Esta sección se revisó contra las pantallas, navegación y controles visibles de la aplicación.',
    use1: 'Abre esta superficie desde la navegación o desde el botón Abrir del manual cuando aparezca.',
    use2: 'Usa los controles visibles de la pantalla real como fuente de verdad; las etiquetas del manual coinciden con la UI actual siempre que es posible.',
    use3: 'Si depende de modelos o servicios locales, revisa LLM local, claves de proveedor y avisos superiores antes de empezar.',
    verify1: 'Comprueba que la página abre, los botones principales se ven, las etiquetas largas ajustan y los estados tienen sentido en este idioma.',
    privacyText: 'More AI prioriza lo local. Los datos locales permanecen en esta máquina salvo que configures un proveedor API, puente, par P2P, acción web o app externa.',
    scenarioText: 'Busca la sección, salta al espacio real, ejecuta la acción segura más pequeña y vuelve aquí si aparece un error o falta configuración.',
  },
  fr: {
    current: 'État actuel',
    use: 'Utilisation',
    check: 'À vérifier',
    privacy: 'Confidentialité et récupération',
    scenario: 'Scénario de travail',
    coeText: 'COE, DugBee et Talk To ont des rôles séparés. DugBee est la voix et l’interface, COE est l’environnement opérationnel conscient de l’écran avec permissions et mémoire, et Talk To ou COE Brain choisit le modèle de raisonnement.',
    genericIntro: '<strong>{{title}}</strong> fait partie de la version actuelle de More AI. Cette section a été vérifiée avec les surfaces, la navigation et les contrôles visibles.',
    use1: 'Ouvrez cette surface depuis la navigation ou le bouton Ouvrir du manuel lorsqu’il est présent.',
    use2: 'Les contrôles visibles dans l’application sont la référence; le manuel reprend les libellés actuels autant que possible.',
    use3: 'Si la surface dépend de modèles ou services locaux, vérifiez LLM local, les clés fournisseur et les bannières d’état.',
    verify1: 'Vérifiez l’ouverture, les boutons principaux, le retour à la ligne des libellés longs et la clarté des états dans cette langue.',
    privacyText: 'More AI est local-first. Les données locales restent sur cette machine sauf configuration explicite d’une API, d’un pont, d’un pair P2P, d’une action web ou d’une app externe.',
    scenarioText: 'Cherchez la section, ouvrez l’espace réel, lancez la plus petite action sûre, puis revenez ici si une erreur ou une configuration manquante apparaît.',
  },
  de: {
    current: 'Aktueller Stand',
    use: 'Verwendung',
    check: 'Prüfen',
    privacy: 'Datenschutz und Wiederherstellung',
    scenario: 'Arbeitsszenario',
    coeText: 'COE, DugBee und Talk To haben getrennte Aufgaben. DugBee ist Stimme und Oberfläche, COE ist die bildschirmbewusste Betriebsumgebung mit Berechtigungen und Gedächtnis, und Talk To oder COE Brain wählt das Denkmodell.',
    genericIntro: '<strong>{{title}}</strong> gehört zum aktuellen More AI Build. Dieser Abschnitt wurde mit sichtbaren App-Flächen, Navigation und Bedienelementen abgeglichen.',
    use1: 'Öffne die Fläche über die Navigation oder über die Öffnen-Schaltfläche im Handbuch, falls sie angezeigt wird.',
    use2: 'Die sichtbaren Bedienelemente der Live-Seite sind maßgeblich; das Handbuch nutzt möglichst dieselben Bezeichnungen.',
    use3: 'Wenn lokale Modelle oder Dienste nötig sind, prüfe Lokales LLM, Provider-Schlüssel und obere Statushinweise.',
    verify1: 'Prüfe, ob die Seite öffnet, Hauptbuttons sichtbar sind, lange Texte umbrechen und Statusmeldungen verständlich sind.',
    privacyText: 'More AI ist lokal zuerst. Lokale Daten bleiben auf diesem Rechner, außer du konfigurierst API, Bridge, P2P, Webaktion oder externe App.',
    scenarioText: 'Suche den Abschnitt, springe zur Live-Fläche, führe die kleinste sichere Aktion aus und kehre bei Fehlern oder fehlender Einrichtung hierher zurück.',
  },
  pt: {
    current: 'Estado atual',
    use: 'Como usar',
    check: 'O que verificar',
    privacy: 'Privacidade e recuperação',
    scenario: 'Cenário de trabalho',
    coeText: 'COE, DugBee e Talk To têm funções separadas. DugBee é a voz e a interface, COE é o ambiente operacional com consciência da tela, permissões e memória, e Talk To ou COE Brain escolhe o modelo de raciocínio.',
    genericIntro: '<strong>{{title}}</strong> faz parte da versão atual do More AI. Esta seção foi conferida com as telas, navegação e controles visíveis.',
    use1: 'Abra esta superfície pela navegação ou pelo botão Abrir do manual quando ele aparecer.',
    use2: 'Use os controles visíveis da tela real como fonte de verdade; o manual acompanha os rótulos atuais sempre que possível.',
    use3: 'Se depender de modelos ou serviços locais, confira LLM local, chaves de provedor e banners de status.',
    verify1: 'Confirme que a página abre, os botões principais aparecem, textos longos quebram linha e os estados fazem sentido.',
    privacyText: 'More AI é local-first. Dados locais ficam nesta máquina salvo configuração explícita de API, ponte, par P2P, ação web ou app externa.',
    scenarioText: 'Pesquise a seção, abra o espaço real, execute a menor ação segura e volte aqui se houver erro ou configuração ausente.',
  },
  zh: {
    current: '当前状态',
    use: '如何使用',
    check: '需要确认',
    privacy: '隐私和恢复',
    scenario: '工作场景',
    coeText: 'COE、DugBee 和 Talk To 分工不同。DugBee 是声音和界面入口，COE 是带屏幕感知、权限和记忆的操作环境，Talk To 或 COE Brain 决定由哪个模型进行推理。',
    genericIntro: '<strong>{{title}}</strong> 属于当前 More AI 构建。本节已根据应用中可见的页面、导航和控件重新核对，而不是沿用旧路线图文本。',
    use1: '从导航栏打开该页面；如果本节显示“打开”按钮，也可以直接跳转到实时工作区。',
    use2: '以真实页面上可见的控件为准；手册中的名称会尽量与当前 UI 标签保持一致。',
    use3: '如果该功能依赖本地模型或服务，请先检查“本地 LLM”、提供商密钥和顶部状态横幅。',
    verify1: '确认页面能打开，主要按钮可见，长标签会换行，并且状态信息在当前语言下清楚可读。',
    privacyText: 'More AI 默认本地优先。本地模型、文档和工作区数据会留在本机，除非你明确配置 API 提供商、桥接、P2P 对等方、网页动作或外部应用。',
    scenarioText: '搜索本节，跳转到实时工作区，先执行最小的安全操作；如果出现错误或缺少设置，再回到这里查看恢复路径。',
  },
  ja: {
    current: '現在の状態',
    use: '使い方',
    check: '確認すること',
    privacy: 'プライバシーと復旧',
    scenario: '作業シナリオ',
    coeText: 'COE、DugBee、Talk To には別々の役割があります。DugBee は声とインターフェイス、COE は画面認識・権限・記憶を持つ操作環境、Talk To または COE Brain は推論モデルを選びます。',
    genericIntro: '<strong>{{title}}</strong> は現在の More AI ビルドの機能です。この節は表示中の画面、ナビゲーション、コントロールに合わせて更新されています。',
    use1: 'ナビゲーション、または表示される場合はマニュアルの「開く」ボタンから開きます。',
    use2: '実際の画面に見えるコントロールを基準にしてください。マニュアルは現在のUIラベルに合わせています。',
    use3: 'ローカルモデルやサービスが必要な場合は、ローカルLLM、プロバイダーキー、上部の状態表示を確認します。',
    verify1: 'ページが開くこと、主要ボタンが見えること、長いラベルが折り返されること、状態表示が読めることを確認します。',
    privacyText: 'More AI はローカル優先です。API、ブリッジ、P2P、Web操作、外部アプリを明示的に設定しない限り、ローカルデータはこの端末に残ります。',
    scenarioText: '節を検索し、実際のワークスペースへ移動し、最小の安全な操作を実行します。エラーや未設定が出たらここに戻ります。',
  },
  ko: {
    current: '현재 상태',
    use: '사용 방법',
    check: '확인할 항목',
    privacy: '개인정보 및 복구',
    scenario: '작업 시나리오',
    coeText: 'COE, DugBee, Talk To는 역할이 다릅니다. DugBee는 음성과 인터페이스이고, COE는 화면 인식, 권한, 메모리를 가진 운영 환경이며, Talk To 또는 COE Brain은 추론 모델을 선택합니다.',
    genericIntro: '<strong>{{title}}</strong>은 현재 More AI 빌드의 기능입니다. 이 섹션은 보이는 화면, 내비게이션, 컨트롤에 맞춰 다시 점검되었습니다.',
    use1: '내비게이션 또는 표시되는 경우 매뉴얼의 열기 버튼으로 이동합니다.',
    use2: '실제 화면의 보이는 컨트롤을 기준으로 삼으세요. 매뉴얼 라벨은 가능한 현재 UI와 일치합니다.',
    use3: '로컬 모델이나 서비스가 필요하면 로컬 LLM, 공급자 키, 상단 상태 배너를 먼저 확인하세요.',
    verify1: '페이지 열림, 주요 버튼 표시, 긴 라벨 줄바꿈, 현재 언어의 상태 메시지 이해 가능 여부를 확인하세요.',
    privacyText: 'More AI는 로컬 우선입니다. API, 브리지, P2P, 웹 작업 또는 외부 앱을 명시적으로 구성하지 않으면 로컬 데이터는 이 컴퓨터에 남습니다.',
    scenarioText: '섹션을 검색하고 실제 작업 공간으로 이동한 뒤 가장 작은 안전한 작업을 실행하세요. 오류나 누락된 설정이 있으면 여기로 돌아오세요.',
  },
  ar: {
    current: 'الحالة الحالية',
    use: 'طريقة الاستخدام',
    check: 'ما يجب التحقق منه',
    privacy: 'الخصوصية والاسترداد',
    scenario: 'سيناريو عمل',
    coeText: 'لدى COE و DugBee و Talk To أدوار منفصلة. DugBee هو الصوت والواجهة، وCOE هو بيئة التشغيل الواعية بالشاشة مع الأذونات والذاكرة، وTalk To أو COE Brain يختار نموذج التفكير.',
    genericIntro: '<strong>{{title}}</strong> جزء من البناء الحالي لـ More AI. تمت مراجعة هذا القسم مقابل الشاشات والتنقل والأزرار الظاهرة في التطبيق.',
    use1: 'افتح هذه المساحة من التنقل أو من زر فتح في الدليل عند ظهوره.',
    use2: 'اعتمد على عناصر التحكم الظاهرة في الصفحة الحية؛ يحاول الدليل مطابقة تسميات الواجهة الحالية.',
    use3: 'إذا احتاجت الميزة إلى نماذج أو خدمات محلية، تحقق من LLM المحلي ومفاتيح المزوّد ولافتات الحالة أولاً.',
    verify1: 'تحقق من فتح الصفحة وظهور الأزرار الأساسية والتفاف النصوص الطويلة ووضوح رسائل الحالة باللغة المختارة.',
    privacyText: 'More AI محلي أولاً. تبقى البيانات المحلية على هذا الجهاز إلا إذا قمت صراحة بإعداد API أو جسر أو P2P أو إجراء ويب أو تطبيق خارجي.',
    scenarioText: 'ابحث عن القسم، انتقل إلى مساحة العمل الحية، نفذ أصغر إجراء آمن، ثم عد هنا إذا ظهر خطأ أو إعداد ناقص.',
  },
  hi: {
    current: 'वर्तमान स्थिति',
    use: 'कैसे उपयोग करें',
    check: 'क्या जाँचना है',
    privacy: 'गोपनीयता और पुनर्प्राप्ति',
    scenario: 'कार्य परिदृश्य',
    coeText: 'COE, DugBee और Talk To की अलग भूमिकाएँ हैं। DugBee आवाज़ और इंटरफ़ेस है, COE स्क्रीन-जागरूक वातावरण है जिसमें अनुमतियाँ और स्मृति हैं, और Talk To या COE Brain तर्क मॉडल चुनता है।',
    genericIntro: '<strong>{{title}}</strong> वर्तमान More AI बिल्ड का हिस्सा है। इस अनुभाग को दिखाई देने वाली स्क्रीन, नेविगेशन और नियंत्रणों से मिलाकर अपडेट किया गया है।',
    use1: 'इसे नेविगेशन से खोलें, या जहाँ उपलब्ध हो वहाँ मैनुअल के खोलें बटन से जाएँ।',
    use2: 'लाइव पेज पर दिखने वाले नियंत्रणों को सत्य मानें; मैनुअल जहाँ संभव हो वर्तमान UI लेबल से मेल खाता है।',
    use3: 'यदि स्थानीय मॉडल या सेवाएँ चाहिए, तो पहले स्थानीय LLM, प्रदाता कुंजियाँ और शीर्ष स्थिति बैनर जाँचें।',
    verify1: 'जाँचें कि पेज खुलता है, मुख्य बटन दिखते हैं, लंबे लेबल सही तरह लिपटते हैं और स्थिति संदेश भाषा में समझ आते हैं।',
    privacyText: 'More AI स्थानीय-प्रथम है। API, ब्रिज, P2P, वेब कार्रवाई या बाहरी ऐप स्पष्ट रूप से कॉन्फ़िगर किए बिना स्थानीय डेटा इसी मशीन पर रहता है।',
    scenarioText: 'अनुभाग खोजें, वास्तविक कार्यक्षेत्र पर जाएँ, सबसे छोटी सुरक्षित कार्रवाई चलाएँ और त्रुटि या अधूरी सेटिंग पर यहाँ लौटें।',
  },
  tr: {
    current: 'Geçerli durum',
    use: 'Nasıl kullanılır',
    check: 'Kontrol edilecekler',
    privacy: 'Gizlilik ve kurtarma',
    scenario: 'Çalışma senaryosu',
    coeText: 'COE, DugBee ve Talk To ayrı görevlere sahiptir. DugBee ses ve arayüzdür, COE izinler ve bellek içeren ekran farkındalıklı işletim ortamıdır, Talk To veya COE Brain ise akıl yürütme modelini seçer.',
    genericIntro: '<strong>{{title}}</strong> geçerli More AI sürümünün parçasıdır. Bu bölüm görünür uygulama yüzeyleri, gezinme ve kontrollerle karşılaştırılarak yenilendi.',
    use1: 'Bu yüzeyi gezinmeden veya varsa Kılavuzdaki Aç düğmesinden aç.',
    use2: 'Canlı sayfadaki görünen kontrolleri doğru kaynak kabul et; kılavuz etiketleri mümkün olduğunca güncel UI ile eşleşir.',
    use3: 'Yerel model veya servis gerekiyorsa önce Yerel LLM, sağlayıcı anahtarları ve üst durum bantlarını kontrol et.',
    verify1: 'Sayfanın açıldığını, ana düğmelerin göründüğünü, uzun etiketlerin sarıldığını ve durum mesajlarının seçili dilde anlaşılır olduğunu doğrula.',
    privacyText: 'More AI yerel önceliklidir. API sağlayıcısı, köprü, P2P eş, web eylemi veya harici uygulama açıkça yapılandırılmadıkça yerel veriler bu makinede kalır.',
    scenarioText: 'Bölümü ara, canlı çalışma alanına geç, en küçük güvenli eylemi çalıştır ve hata veya eksik kurulum varsa buraya dön.',
  },
};

const languageSupportByLang = {
  en: [
    '<h3>Language support</h3>',
    '<p>More AI currently wraps the application shell and this Manual in <strong>11 languages</strong>: English, Spanish, French, German, Portuguese, Chinese, Japanese, Korean, Arabic, Hindi, and Turkish. Use the header language button or Settings &gt; Language to switch. Product names such as Ollama, HuggingFace, LM Studio, OpenRouter, COE, and DugBee remain product names so setup instructions stay recognizable.</p>',
  ].join(''),
  es: [
    '<h3>Compatibilidad de idiomas</h3>',
    '<p>More AI muestra la interfaz de la aplicacion y este Manual en <strong>11 idiomas</strong>: ingles, espanol, frances, aleman, portugues, chino, japones, coreano, arabe, hindi y turco. Usa el boton de idioma del encabezado o Configuracion &gt; Idioma para cambiar. Los nombres de productos como Ollama, HuggingFace, LM Studio, OpenRouter, COE y DugBee se mantienen para que las instrucciones de configuracion sigan siendo reconocibles.</p>',
  ].join(''),
  fr: [
    '<h3>Langues prises en charge</h3>',
    '<p>More AI affiche maintenant l interface de l application et ce manuel en <strong>11 langues</strong> : anglais, espagnol, francais, allemand, portugais, chinois, japonais, coreen, arabe, hindi et turc. Utilisez le bouton de langue dans l en-tete ou Parametres &gt; Langue pour changer. Les noms de produits comme Ollama, HuggingFace, LM Studio, OpenRouter, COE et DugBee restent inchanges pour que les consignes de configuration restent reconnaissables.</p>',
  ].join(''),
  de: [
    '<h3>Sprachunterstuetzung</h3>',
    '<p>More AI stellt die App-Oberflaeche und dieses Handbuch derzeit in <strong>11 Sprachen</strong> bereit: Englisch, Spanisch, Franzoesisch, Deutsch, Portugiesisch, Chinesisch, Japanisch, Koreanisch, Arabisch, Hindi und Tuerkisch. Wechsle die Sprache ueber die Schaltflaeche im Header oder Einstellungen &gt; Sprache. Produktnamen wie Ollama, HuggingFace, LM Studio, OpenRouter, COE und DugBee bleiben unveraendert, damit Setup-Anweisungen wiedererkennbar bleiben.</p>',
  ].join(''),
  pt: [
    '<h3>Suporte a idiomas</h3>',
    '<p>More AI mostra a interface do aplicativo e este Manual em <strong>11 idiomas</strong>: ingles, espanhol, frances, alemao, portugues, chines, japones, coreano, arabe, hindi e turco. Use o botao de idioma no cabecalho ou Configuracoes &gt; Idioma para trocar. Nomes de produtos como Ollama, HuggingFace, LM Studio, OpenRouter, COE e DugBee permanecem iguais para que as instrucoes de configuracao continuem reconheciveis.</p>',
  ].join(''),
  zh: [
    '<h3>语言支持</h3>',
    '<p>More AI 当前将应用界面和本手册覆盖到 <strong>11 种语言</strong>：英语、西班牙语、法语、德语、葡萄牙语、中文、日语、韩语、阿拉伯语、印地语和土耳其语。请使用顶部语言按钮或“设置 &gt; 语言”进行切换。Ollama、HuggingFace、LM Studio、OpenRouter、COE 和 DugBee 等产品名称会保留原名，方便识别安装和配置说明。</p>',
  ].join(''),
  ja: [
    '<h3>言語サポート</h3>',
    '<p>More AI は現在、アプリの画面とこのマニュアルを <strong>11 言語</strong>で表示します。英語、スペイン語、フランス語、ドイツ語、ポルトガル語、中国語、日本語、韓国語、アラビア語、ヒンディー語、トルコ語に対応しています。ヘッダーの言語ボタン、または 設定 &gt; 言語 から切り替えます。Ollama、HuggingFace、LM Studio、OpenRouter、COE、DugBee などの製品名は、セットアップ手順を見つけやすくするため原名のまま表示します。</p>',
  ].join(''),
  ko: [
    '<h3>언어 지원</h3>',
    '<p>More AI는 현재 앱 화면과 이 매뉴얼을 <strong>11개 언어</strong>로 제공합니다: 영어, 스페인어, 프랑스어, 독일어, 포르투갈어, 중국어, 일본어, 한국어, 아랍어, 힌디어, 터키어. 상단 언어 버튼 또는 설정 &gt; 언어에서 변경할 수 있습니다. Ollama, HuggingFace, LM Studio, OpenRouter, COE, DugBee 같은 제품 이름은 설정 안내를 쉽게 알아볼 수 있도록 그대로 유지됩니다.</p>',
  ].join(''),
  ar: [
    '<h3>دعم اللغات</h3>',
    '<p>يعرض More AI واجهة التطبيق وهذا الدليل حاليا في <strong>11 لغة</strong>: الإنجليزية، الإسبانية، الفرنسية، الألمانية، البرتغالية، الصينية، اليابانية، الكورية، العربية، الهندية، والتركية. استخدم زر اللغة في الرأس أو الإعدادات &gt; اللغة للتبديل. تبقى أسماء المنتجات مثل Ollama و HuggingFace و LM Studio و OpenRouter و COE و DugBee كما هي حتى تبقى تعليمات الإعداد سهلة التعرف.</p>',
  ].join(''),
  hi: [
    '<h3>भाषा समर्थन</h3>',
    '<p>More AI अभी ऐप शेल और इस मैनुअल को <strong>11 भाषाओं</strong> में दिखाता है: अंग्रेजी, स्पेनिश, फ्रेंच, जर्मन, पुर्तगाली, चीनी, जापानी, कोरियाई, अरबी, हिंदी और तुर्की। भाषा बदलने के लिए हेडर का भाषा बटन या Settings &gt; Language उपयोग करें। Ollama, HuggingFace, LM Studio, OpenRouter, COE और DugBee जैसे उत्पाद नाम वैसे ही रखे जाते हैं ताकि सेटअप निर्देश पहचानने में आसान रहें।</p>',
  ].join(''),
  tr: [
    '<h3>Dil destegi</h3>',
    '<p>More AI uygulama kabugunu ve bu kilavuzu su anda <strong>11 dilde</strong> sunar: Ingilizce, Ispanyolca, Fransizca, Almanca, Portekizce, Cince, Japonca, Korece, Arapca, Hintce ve Turkce. Dili degistirmek icin ust basliktaki dil dugmesini veya Ayarlar &gt; Dil secenegini kullan. Ollama, HuggingFace, LM Studio, OpenRouter, COE ve DugBee gibi urun adlari, kurulum talimatlari kolay taninsin diye ayni kalir.</p>',
  ].join(''),
};

function languageSupportFor(lang) {
  return languageSupportByLang[lang] || languageSupportByLang.en;
}

function titleFor(localeJson, chapter) {
  return localeJson[chapter.titleKey] || chapter.defaultTitle;
}

function englishCoe() {
  return [
    '<p><strong>COE</strong> means <strong>Cognitive Operating Environment</strong>. It is the app-wide companion layer that travels with you across More AI. When COE is on, it knows the surface you are using, the visible controls a human would recognize, the selected brain, the current permission mode, and enough recent conversation context to help without making you repeat yourself.</p>',
    '<h3>COE vs DugBee</h3><ul><li><strong>DugBee</strong> is the voice, avatar, text box, and friendly doorway you talk through.</li><li><strong>COE</strong> is the persistent operating environment that adds screen awareness, memory, permissions, and tool routing.</li><li><strong>The selected model</strong> is the brain speaking through DugBee. It can be DugBee Local skills, BitNet, Ollama, API models, catalog models, bridge models, or peer models depending on what is configured.</li></ul>',
    '<h3>How to use COE without a microphone</h3><ol><li>Turn <strong>COE On</strong> in the top command bar.</li><li>Use the COE text box to ask about the current screen, request navigation, draft code, explain controls, or hand work to an available agent.</li><li>Turn off <strong>Speak replies</strong> for silent typed mode, or leave it on to hear DugBee speak the answer.</li></ol>',
    '<h3>How to choose who COE is</h3><p>Use the <strong>COE Brain</strong> selector in the command bar or the <strong>Talk To</strong> selector in the header. DugBee remains the voice and interface while the selected brain supplies the reasoning. If you choose a local model, More AI may need to start the local runtime first. If you choose an API model, it uses your configured key and route.</p>',
    '<h3>How COE works in the IDE</h3><p>In the IDE, COE can see the active file, editor surface, running agent state, selected models, and recent agent messages. In Ask or Guide mode it explains and points. In Draft mode it prepares code or instructions without applying them. In Do mode it can hand work to the coding agent after permission checks. During active coding, use <strong>Stop / Change Direction</strong>, <kbd>Escape</kbd>, or <kbd>Ctrl+.</kbd> to interrupt and preserve partial work.</p>',
    '<h3>How COE works in WebView and pop-outs</h3><p>In AI WebView and browser-like pop-out surfaces, COE starts conservatively. It can answer questions about the page and guide you, but higher-impact actions require inspection and permission. COE should refer to controls by the human-facing label you see on screen, not by internal component names.</p>',
    '<h3>How COE permissions protect you</h3><p>COE has permission modes: <strong>Ask</strong>, <strong>Guide</strong>, <strong>Draft</strong>, <strong>Do</strong>, and <strong>Play</strong>. Risky actions such as file writes, shell commands, web actions, generation starts, external app calls, and OS actions require the right mode and confirmation. A panic/stop path cancels active COE work when possible.</p>',
    '<h3>Location, weather, news, and freshness labels</h3><p>COE uses ranked context sources. A saved user profile has the highest confidence. Permissioned current location can be used for one request. Timezone and network hints are weaker and must be labeled as approximate. If COE does not know your ZIP or exact location, it should say so instead of guessing. Weather, news, and event answers should include freshness or provider labels.</p>',
    '<h3>Speech summaries vs work output</h3><p>DugBee speech is for natural human communication. Code blocks, JSON, logs, diffs, and long technical output belong in the work panel, not in the TTS channel. COE may say a short summary aloud while the full code, audit, document, or result appears in the correct workspace.</p>',
    '<h3>Voice barge-in and stopping</h3><p>When conversation mode is active and the browser audio APIs support it, COE listens for your voice while DugBee is speaking. If you talk over DugBee, speech stops, active model/tool work is interrupted where possible, and the next thing you say is treated as a correction to the interrupted answer. If voice barge-in is unavailable, use the existing push-to-interrupt controls instead.</p>',
    '<h3>Visual landmarks</h3><ul><li><strong>COE command bar:</strong> top-right command area with COE Brain, DugBee Voice, permission mode, text input, speak toggle, history, and Turn COE On/Off.</li><li><strong>Model selector:</strong> the Talk To selector chooses which brain DugBee and COE speak through.</li><li><strong>Live-context tools:</strong> location, weather, news, and events answers show confidence and freshness labels when available.</li><li><strong>Interrupt controls:</strong> IDE Stop / Change Direction button, <kbd>Escape</kbd>, <kbd>Ctrl+.</kbd>, COE panic stop, and voice barge-in all route through the same safe-cancellation idea.</li></ul>',
  ].join('');
}

function localizedCoe(pack, title) {
  return [
    `<p><strong>${escapeHtml(title)}</strong> ${pack.genericIntro.replace('<strong>{{title}}</strong>', '')}</p>`,
    `<h3>${pack.current}</h3><p>${pack.coeText}</p>`,
    `<h3>${pack.use}</h3><ol><li>${pack.use1}</li><li>${pack.use2}</li><li>${pack.use3}</li></ol>`,
    `<h3>${pack.check}</h3><p>${pack.verify1}</p>`,
    `<h3>${pack.privacy}</h3><p>${pack.privacyText}</p>`,
  ].join('');
}

const manualTruthChapterIds = new Set([
  'welcome',
  'ai',
  'local-models',
  'online-models',
  'downloader',
  'hf-token',
  'settings',
  'provider-matrix',
  'ollama-status',
  'troubleshooting',
  'music',
]);

const englishManualTruth = {
  welcome: {
    current: [
      'More AI starts with a visible shell and first-run progress instead of a blank setup pause.',
      'First-run scans existing Ollama models, LM Studio GGUF folders, Hugging Face cache assets, More AI managed folders, and local runtimes before offering downloads.',
      'The base installer does not bundle large model weights. Starter Pack downloads require explicit user approval.',
    ],
    use: [
      'Use the top navigation for Chat, Build, AI Colosseum, AI WebView, Collaborate, Create, and Platform surfaces.',
      'Open Settings > Local LLM when the startup banner says no usable local model is available.',
      'Use hosted/API models only after configuring an account-backed provider key or OpenRouter route.',
    ],
    verify: [
      'A usable model or guided setup path is visible after startup.',
      'No feature claims to be ready when its runtime is missing.',
      'Release builds use real runtime/model commands; mock responses are test-only.',
    ],
  },
  ai: {
    current: [
      'The AI Registry and Model Setup Center separate discovered assets from runnable models.',
      'Chat-capable selectors use shared selectability rules so disabled, offline, deprecated, wrong-purpose, or reserved voice rows do not become normal Chat choices.',
      'Free or account-backed API routes can remain visible when clearly labeled; automated tests still block live paid execution by default.',
    ],
    use: [
      'Review model route, capability, cost, key status, and runtime health before enabling a model.',
      'Use setup actions for missing keys, missing runtimes, or inventory-only assets instead of forcing a broken selection.',
      'Refresh inventory after importing or repairing local models so selectors update without restarting the app.',
    ],
    verify: [
      'Every runnable row has a real provider route or local runtime path.',
      'Reserved DugBee/TTS rows stay out of normal Chat while serving the voice lane.',
      'OpenRouter/direct duplicates show route and cost labels instead of hiding the distinction.',
    ],
  },
  'local-models': {
    current: [
      'Ollama is managed external in this release: More AI can install, start, stop, repair, scan, and import it, but the installer must not claim Ollama is bundled.',
      'llama.cpp / BitNet is the More AI-owned CPU-safe runtime when bitnet_engine\\llama-server.exe is present.',
      'LM Studio folders and Hugging Face GGUF files can be discovered while those apps are not running; compatible GGUF imports should route through More AI\'s managed CPU-safe path when possible.',
    ],
    use: [
      'Start with Settings > Local LLM to inspect runtime status and discovered local assets.',
      'Import existing GGUF files or Ollama disk manifests before downloading anything new.',
      'Choose the CPU-safe BitNet/llama.cpp starter on no-GPU or low-resource machines unless a better local runtime is already ready.',
    ],
    verify: [
      'Inventory-only transformer weights do not appear as runnable Chat models.',
      'Partial .incomplete downloads remain unsupported until resumed or re-downloaded.',
      'Exact model names with underscores and colons survive Talk To, COE, Chat, and DugBee selection.',
    ],
  },
  'online-models': {
    current: [
      'Online providers are supported through configured user accounts, direct API routes, OpenAI-compatible endpoints, and OpenRouter.',
      'A no-local-model machine may use hosted/API models, but More AI should still offer a local Starter Pack path.',
      'Paid-provider Swarm and Colosseum execution should require human awareness and must not run in default no-money automation.',
    ],
    use: [
      'Configure provider keys before selecting provider rows that require an account.',
      'Prefer OpenRouter or free/account-backed routes when local hardware cannot run the requested model.',
      'Check cost and route labels before starting multi-model runs.',
    ],
    verify: [
      'Missing API keys become setup actions or disabled rows.',
      'Provider errors are shown as plain-language setup/runtime messages with diagnostics available separately.',
      'No automated test profile sends live paid traffic without an explicit human opt-in.',
    ],
  },
  downloader: {
    current: [
      'Model downloads are user-approved setup actions, not hidden installer side effects.',
      'The downloader distinguishes chat models, BitNet/llama.cpp GGUF assets, image/audio/video assets, and inventory-only files.',
      'Offline export is the path for a large installer that includes chosen runtimes and model weights.',
    ],
    use: [
      'Scan first, import compatible existing assets, then download only what is still missing.',
      'Review model size, hardware fit, license/gated status, and target workspace before downloading.',
      'Use retry/resume guidance for canceled or partial downloads.',
    ],
    verify: [
      'Downloaded assets register only in compatible selectors.',
      'Large or hardware-mismatched models warn instead of silently failing later.',
      'Offline packs list included runtimes, models, licenses, and expected size.',
    ],
  },
  'hf-token': {
    current: [
      'Hugging Face tokens are needed only for gated or license-restricted downloads.',
      'Existing Hugging Face cache folders are scanned without requiring the Hugging Face app or website to be open.',
      'Only compatible local assets become runnable; generic transformer weights stay inventory-only until a supported runner is available.',
    ],
    use: [
      'Add a token when a model requires gate approval or authenticated download.',
      'Use local inventory to see which cached files are GGUF, image, audio, video, unsupported, or incomplete.',
      'Import compatible GGUF into the More AI CPU-safe runtime instead of making the user run another desktop app.',
    ],
    verify: [
      'Gated models explain the missing token or license step.',
      'Partial downloads are clearly marked and not registered as runnable.',
      'Token handling stays in protected backend/storage paths, not plain visible UI state.',
    ],
  },
  settings: {
    current: [
      'Settings > Local LLM is the setup hub for model discovery, runtime dependency status, Starter Pack choices, and repair actions.',
      'Runtime rows expose ownership truth: bundled More AI, managed external, guided external, host platform, or inventory-only.',
      'The first-run wizard offers existing models, CPU-safe starter, full local Starter Pack, hosted/API setup, or skip for now.',
    ],
    use: [
      'Use Refresh Status after installing or repairing a runtime.',
      'Choose a setup intent first, then inspect advanced details only when needed.',
      'Use diagnostics when a runtime reports missing, warning, warming, repairable, or unsupported.',
    ],
    verify: [
      'Ollama is labeled managed external, not bundled.',
      'BitNet/llama.cpp is labeled bundled More AI only when the engine binary is present.',
      'Skip and Cancel explain that a local model or API key is needed for the best AI experience.',
    ],
  },
  'provider-matrix': {
    current: [
      'The provider matrix compares local runtimes, direct API providers, OpenRouter routes, bridge routes, and peer routes by health, capability, cost, and account status.',
      'Selectable provider rows must map to a real endpoint or a clear setup action.',
      'LM Studio, vLLM, llama.cpp, and BitNet cannot silently fall back to the Ollama port.',
    ],
    use: [
      'Check provider health before starting a long Chat, Swarm, Colosseum, or IDE run.',
      'Use direct provider rows when you have a key and want the direct route; use OpenRouter when a single routed account is preferred.',
      'Treat unavailable providers as setup tasks, not selectable execution models.',
    ],
    verify: [
      'Blank local endpoints fail closed except for approved safe defaults such as Ollama, LM Studio, and vLLM.',
      'Cost labels are visible for routes that can spend money.',
      'No provider row hides the need for an account, key, runtime, or server.',
    ],
  },
  'ollama-status': {
    current: [
      'The local server controls manage Ollama process state for the user, but Ollama remains an external managed runtime in this release.',
      'Existing Ollama disk manifests can be imported even when the Ollama daemon is not running.',
      'When inference is requested, More AI should start or repair the managed Ollama route instead of telling the user to hunt for a terminal command.',
    ],
    use: [
      'Use Start Local Server, Stop Local Server, or Repair from the visible controls when Ollama status is stale.',
      'Use Refresh after changing OLLAMA_MODELS or installing a new local model.',
      'If Ollama is not the right path for the machine, use the BitNet/llama.cpp starter or hosted/API route.',
    ],
    verify: [
      'Ollama model names import exactly, including underscores and colons.',
      'A stopped Ollama app does not prevent disk inventory, but chat execution still needs a running managed route.',
      'Other local providers never borrow the Ollama endpoint silently.',
    ],
  },
  troubleshooting: {
    current: [
      'Troubleshooting should start with plain-language status and one repair action before showing logs or stack traces.',
      'Startup issues should show visible progress phases and write diagnostics instead of leaving a blank window.',
      'Installer issues are split by installer family: NSIS EXE is recommended; MSI remains blocked as an equal installer until visual and launch validation passes.',
    ],
    use: [
      'Refresh UI for renderer glitches, then use Restart UI only when the page is stuck.',
      'Use Local LLM repair for runtime/model problems and Diagnostics Export for support.',
      'For installed-build issues, capture the installer type, launch path, display scaling, startup log, and first-run model state.',
    ],
    verify: [
      'Critical UI faults offer Export Diagnostics and Restart UI.',
      'Raw ports, stack traces, and Python paths stay behind details unless needed for support.',
      'Release notes do not present the MSI as equal until clean-machine screenshots and launch logs prove it.',
    ],
  },
  music: {
    current: [
      'Music Studio uses a separate ACE-Step Python runtime when python_music_env.zip is packaged or extracted.',
      'ACE-Step is a music-generation runtime, not an Ollama, LM Studio, or Hugging Face chat model.',
      'Large music model weights remain managed/on-demand unless a dedicated offline export includes them.',
    ],
    use: [
      'Check Music runtime readiness before generating audio.',
      'Use the guided setup path when ACE-Step or FFmpeg/media tools are missing.',
      'Export generated media from the workspace after the runtime reports completion.',
    ],
    verify: [
      'Music runtime failures do not register as broken Chat models.',
      'FFmpeg/media dependency errors show a repair/download path.',
      'Installer packaging includes the ACE-Step runtime zip when this release expects local music generation.',
    ],
  },
};

const localizedSetupTruth = {
  en: {
    headline: 'Current setup truth',
    scan: 'More AI scans existing Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI, and More AI model folders before downloading anything.',
    ownership: 'Ollama is managed external; llama.cpp / BitNet is the More AI-owned CPU-safe path when the engine is packaged.',
    consent: 'Large model downloads and paid/API routes require user setup or consent.',
    noMock: 'Compiled EXE/MSI builds must use real commands and manifests. Mock model success is test-only.',
  },
  es: {
    headline: 'Verdad actual de configuración',
    scan: 'More AI analiza modelos existentes de Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI y carpetas de More AI antes de descargar nada.',
    ownership: 'Ollama es un runtime externo administrado; llama.cpp / BitNet es la ruta CPU segura propia de More AI cuando el motor está incluido.',
    consent: 'Las descargas grandes de modelos y las rutas API/de pago requieren configuración o consentimiento del usuario.',
    noMock: 'Los EXE/MSI compilados deben usar comandos y manifiestos reales. El éxito simulado de modelos es solo para pruebas.',
  },
  fr: {
    headline: 'Vérité actuelle de configuration',
    scan: 'More AI analyse les modèles existants Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI et les dossiers More AI avant tout téléchargement.',
    ownership: 'Ollama est un runtime externe géré; llama.cpp / BitNet est le chemin CPU sûr détenu par More AI quand le moteur est fourni.',
    consent: 'Les gros téléchargements de modèles et les routes API/payantes exigent une configuration ou un accord utilisateur.',
    noMock: 'Les builds EXE/MSI compilés doivent utiliser de vraies commandes et de vrais manifestes. Les succès simulés sont réservés aux tests.',
  },
  de: {
    headline: 'Aktuelle Setup-Wahrheit',
    scan: 'More AI scannt vorhandene Ollama-, LM Studio-, Hugging Face-, llama.cpp/BitNet-, ComfyUI- und More AI-Modellordner, bevor etwas geladen wird.',
    ownership: 'Ollama ist ein verwalteter externer Runtime; llama.cpp / BitNet ist der CPU-sichere More AI-Pfad, wenn die Engine paketiert ist.',
    consent: 'Grosse Modelldownloads und API-/Bezahlrouten brauchen Einrichtung oder Zustimmung des Benutzers.',
    noMock: 'Kompilierte EXE/MSI-Builds muessen echte Befehle und Manifeste verwenden. Simulierter Modellerfolg ist nur fuer Tests.',
  },
  pt: {
    headline: 'Verdade atual de configuração',
    scan: 'More AI verifica modelos existentes de Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI e pastas do More AI antes de baixar qualquer coisa.',
    ownership: 'Ollama é um runtime externo gerenciado; llama.cpp / BitNet é o caminho seguro para CPU próprio do More AI quando o motor está empacotado.',
    consent: 'Downloads grandes de modelos e rotas API/pagas exigem configuração ou consentimento do usuário.',
    noMock: 'Builds EXE/MSI compilados devem usar comandos e manifestos reais. Sucesso simulado de modelo é apenas para testes.',
  },
  zh: {
    headline: '当前设置事实',
    scan: 'More AI 会先扫描已有的 Ollama、LM Studio、Hugging Face、llama.cpp/BitNet、ComfyUI 和 More AI 模型文件夹，然后才提供下载。',
    ownership: 'Ollama 在此版本中是受 More AI 管理的外部运行时；打包引擎存在时，llama.cpp / BitNet 是 More AI 自有的 CPU 安全路径。',
    consent: '大型模型下载以及付费/API 路由需要用户设置或明确同意。',
    noMock: '编译后的 EXE/MSI 必须使用真实命令和真实清单。模拟模型成功只能用于测试。',
  },
  ja: {
    headline: '現在のセットアップ事実',
    scan: 'More AI はダウンロード前に、既存の Ollama、LM Studio、Hugging Face、llama.cpp/BitNet、ComfyUI、More AI のモデルフォルダーを確認します。',
    ownership: 'Ollama は管理対象の外部ランタイムです。llama.cpp / BitNet はエンジン同梱時の More AI 所有のCPU安全パスです。',
    consent: '大きなモデルのダウンロードや有料/APIルートには、ユーザーの設定または同意が必要です。',
    noMock: 'コンパイル済み EXE/MSI は実コマンドと実マニフェストを使います。モデル成功のモックはテスト専用です。',
  },
  ko: {
    headline: '현재 설정 사실',
    scan: 'More AI는 다운로드 전에 기존 Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI, More AI 모델 폴더를 먼저 스캔합니다.',
    ownership: 'Ollama는 관리되는 외부 런타임입니다. llama.cpp / BitNet은 엔진이 포함된 경우 More AI가 소유한 CPU 안전 경로입니다.',
    consent: '큰 모델 다운로드와 유료/API 경로는 사용자 설정 또는 동의가 필요합니다.',
    noMock: '컴파일된 EXE/MSI는 실제 명령과 실제 매니페스트를 사용해야 합니다. 모델 성공 모의 처리는 테스트 전용입니다.',
  },
  ar: {
    headline: 'حقيقة الإعداد الحالية',
    scan: 'يفحص More AI نماذج Ollama و LM Studio و Hugging Face و llama.cpp/BitNet و ComfyUI ومجلدات More AI الموجودة قبل تنزيل أي شيء.',
    ownership: 'Ollama وقت تشغيل خارجي مُدار؛ و llama.cpp / BitNet هو مسار More AI الآمن للمعالج عندما يكون المحرك مرفقا.',
    consent: 'تنزيلات النماذج الكبيرة ومسارات API أو المدفوعة تحتاج إعدادا أو موافقة من المستخدم.',
    noMock: 'يجب أن تستخدم حزم EXE/MSI المجمعة أوامر وملفات بيان حقيقية. نجاح النموذج الوهمي مخصص للاختبار فقط.',
  },
  hi: {
    headline: 'वर्तमान सेटअप सच',
    scan: 'More AI कुछ डाउनलोड करने से पहले मौजूदा Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI और More AI मॉडल फ़ोल्डर स्कैन करता है।',
    ownership: 'Ollama इस रिलीज में managed external runtime है; engine पैक होने पर llama.cpp / BitNet More AI का CPU-safe path है।',
    consent: 'बड़े model downloads और paid/API routes के लिए user setup या consent चाहिए।',
    noMock: 'Compiled EXE/MSI builds में real commands और manifests ही होने चाहिए। Mock model success केवल testing के लिए है।',
  },
  tr: {
    headline: 'Güncel kurulum gerçeği',
    scan: 'More AI indirme yapmadan önce mevcut Ollama, LM Studio, Hugging Face, llama.cpp/BitNet, ComfyUI ve More AI model klasörlerini tarar.',
    ownership: 'Ollama yönetilen harici runtime olarak kalır; llama.cpp / BitNet motor paketliyse More AI sahipli CPU-güvenli yoldur.',
    consent: 'Büyük model indirmeleri ve ücretli/API rotaları kullanıcı kurulumu veya onayı gerektirir.',
    noMock: 'Derlenmiş EXE/MSI gerçek komutlar ve manifestler kullanmalıdır. Sahte model başarısı yalnızca test içindir.',
  },
};

function listItems(items) {
  return `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`;
}

function orderedItems(items) {
  return `<ol>${items.map(item => `<li>${item}</li>`).join('')}</ol>`;
}

function englishSpecialBody(chapter, title) {
  const details = englishManualTruth[chapter.id];
  if (!details) return null;
  const languageSupport = chapter.id === 'welcome' ? languageSupportFor('en') : '';
  return [
    `<p><strong>${escapeHtml(title)}</strong> ${englishPurpose[chapter.id] || 'covers this current More AI surface and setup path.'}</p>`,
    '<h3>Current build reality</h3>',
    listItems(details.current),
    '<h3>How to use it</h3>',
    orderedItems(details.use),
    '<h3>What to verify</h3>',
    listItems(details.verify),
    languageSupport,
    '<h3>Privacy, cost, and release integrity</h3>',
    '<p>More AI is local-first. Local work stays on this machine unless you configure a provider, bridge, peer, web action, or external app. Release builds must use real runtime commands, real manifests, and real setup/import/download flows; mock model success belongs only in test fixtures.</p>',
  ].join('');
}

function localizedSpecialBody(chapter, title, pack, lang) {
  if (!manualTruthChapterIds.has(chapter.id)) return null;
  const truth = localizedSetupTruth[lang] || localizedSetupTruth.en;
  const languageSupport = chapter.id === 'welcome' ? languageSupportFor(lang) : '';
  const open = chapter.hasOpen ? pack.use1 : pack.use2;
  return [
    `<p>${interpolate(pack.genericIntro, { title: escapeHtml(title) })}</p>`,
    `<h3>${truth.headline}</h3>`,
    `<ul><li>${truth.scan}</li><li>${truth.ownership}</li><li>${truth.consent}</li><li>${truth.noMock}</li></ul>`,
    `<h3>${pack.use}</h3><ol><li>${open}</li><li>${pack.use3}</li><li>${pack.scenarioText}</li></ol>`,
    `<h3>${pack.check}</h3><p>${pack.verify1}</p>`,
    languageSupport,
    `<h3>${pack.privacy}</h3><p>${pack.privacyText}</p>`,
  ].join('');
}

function englishBody(chapter, title) {
  if (chapter.id === 'coe') return englishCoe();
  const specialBody = englishSpecialBody(chapter, title);
  if (specialBody) return specialBody;
  const languageSupport = chapter.id === 'welcome' ? languageSupportFor('en') : '';
  const purpose = englishPurpose[chapter.id] || 'covers this current More AI surface, its visible controls, setup requirements, and recovery path.';
  const openText = chapter.hasOpen
    ? 'Use the Manual Open button or the matching top navigation item to jump to the live workspace.'
    : 'This is a reference section; use the surrounding feature sections to reach the live workspace when applicable.';
  return [
    `<p><strong>${escapeHtml(title)}</strong> ${purpose}</p>`,
    '<h3>Current build reality</h3>',
    '<p>This section has been refreshed against the current application shell, visible navigation, and active controls. It avoids old roadmap-only claims and describes what the app exposes now.</p>',
    '<h3>How to use it</h3>',
    `<ol><li>${openText}</li><li>Use visible page controls as the source of truth; labels in this Manual intentionally match the current UI wherever possible.</li><li>If a feature depends on local services or configured providers, check <strong>Settings &gt; Local LLM</strong>, provider keys, and top status banners before starting.</li></ol>`,
    '<h3>What to verify</h3>',
    '<ul><li>The surface opens without a critical UI fault.</li><li>Primary buttons and status labels are visible and wrap in the selected language.</li><li>Generated work, files, external actions, and API calls happen only after the required setup and permissions are in place.</li></ul>',
    languageSupport,
    '<h3>Privacy and recovery</h3>',
    '<p>More AI is local-first. Local model, document, and workspace data stay on this machine unless you explicitly configure an API provider, bridge, P2P peer, web action, or external app. If the surface is stuck, refresh the UI, restart the local server if needed, then use diagnostics/export logs for deeper troubleshooting.</p>',
  ].join('');
}

function localizedBody(chapter, title, pack, lang) {
  if (chapter.id === 'coe') return localizedCoe(pack, title);
  const specialBody = localizedSpecialBody(chapter, title, pack, lang);
  if (specialBody) return specialBody;
  const open = chapter.hasOpen ? pack.use1 : pack.use2;
  const languageSupport = chapter.id === 'welcome' ? languageSupportFor(lang) : '';
  return [
    `<p>${interpolate(pack.genericIntro, { title: escapeHtml(title) })}</p>`,
    `<h3>${pack.current}</h3><p>${pack.verify1}</p>`,
    `<h3>${pack.use}</h3><ol><li>${open}</li><li>${pack.use2}</li><li>${pack.use3}</li></ol>`,
    languageSupport,
    `<h3>${pack.privacy}</h3><p>${pack.privacyText}</p>`,
    `<div class="manual-scenario"><div class="manual-scenario-title">${pack.scenario}</div><p>${pack.scenarioText}</p></div>`,
  ].join('');
}

for (const lang of LANGS) {
  const localeFile = path.join(I18N_DIR, `${lang}.json`);
  const locale = readJson(localeFile);
  for (const [key, values] of Object.entries(localeAdditions)) {
    locale[key] = values[lang] ?? values.en;
  }
  writeJson(localeFile, locale);

  const pack = packs[lang] ?? packs.en;
  const manualBody = {};
  for (const chapter of chapters) {
    const title = titleFor(locale, chapter);
    manualBody[chapter.id] = lang === 'en'
      ? englishBody(chapter, title)
      : localizedBody(chapter, title, pack, lang);
  }
  writeJson(path.join(I18N_DIR, `manual_body_${lang}.json`), manualBody);
  console.log(`manual_body_${lang}.json refreshed: ${Object.keys(manualBody).length} visible sections`);
}
