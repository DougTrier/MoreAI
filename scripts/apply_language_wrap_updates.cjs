#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'src', 'i18n');
const LOCALES = ['en', 'es', 'fr', 'de', 'pt', 'zh', 'ja', 'ko', 'ar', 'hi', 'tr'];
const MANUAL_LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'hi', 'ja', 'ko', 'pt', 'tr', 'zh'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

const localeAdditions = {
  'manual.dugbee': {
    en: 'DugBee - Your AI Assistant',
    es: 'DugBee - Tu asistente de IA',
    fr: 'DugBee - Votre assistant IA',
    de: 'DugBee - Ihr KI-Assistent',
    pt: 'DugBee - Seu assistente de IA',
    zh: 'DugBee - 你的 AI 助手',
    ja: 'DugBee - あなたの AI アシスタント',
    ko: 'DugBee - AI 어시스턴트',
    ar: 'DugBee - مساعدك الذكي',
    hi: 'DugBee - आपका AI सहायक',
    tr: 'DugBee - Yapay zeka asistanınız',
  },
  'manual.coe': {
    en: 'COE - Cognitive Operating Environment',
    es: 'COE - Entorno operativo cognitivo',
    fr: 'COE - Environnement d’exploitation cognitif',
    de: 'COE - Kognitive Betriebsumgebung',
    pt: 'COE - Ambiente operacional cognitivo',
    zh: 'COE - 认知操作环境',
    ja: 'COE - 認知オペレーティング環境',
    ko: 'COE - 인지 운영 환경',
    ar: 'COE - بيئة التشغيل المعرفية',
    hi: 'COE - संज्ञानात्मक संचालन वातावरण',
    tr: 'COE - Bilişsel işletim ortamı',
  },
  'manual.ai': {
    en: 'AI Registry & Model Setup',
    es: 'Registro de IA y configuración de modelos',
    fr: 'Registre IA et configuration des modèles',
    de: 'KI-Registrierung und Modell-Einrichtung',
    pt: 'Registro de IA e configuração de modelos',
    zh: 'AI 注册表和模型设置',
    ja: 'AI レジストリとモデル設定',
    ko: 'AI 레지스트리 및 모델 설정',
    ar: 'سجل الذكاء الاصطناعي وإعداد النماذج',
    hi: 'AI रजिस्ट्री और मॉडल सेटअप',
    tr: 'AI kayıt defteri ve model kurulumu',
  },
  'manual.voiceStudio': {
    en: 'Voice Studio',
    es: 'Estudio de voz',
    fr: 'Studio vocal',
    de: 'Voice Studio',
    pt: 'Estudio de voz',
    zh: '语音工作室',
    ja: 'ボイススタジオ',
    ko: '보이스 스튜디오',
    ar: 'استوديو الصوت',
    hi: 'वॉइस स्टूडियो',
    tr: 'Ses stüdyosu',
  },
  'manual.agentLoop': {
    en: 'Agent Loop & Conductor Mode',
    es: 'Bucle de agente y modo Conductor',
    fr: 'Boucle d’agent et mode Conducteur',
    de: 'Agentenschleife und Conductor-Modus',
    pt: 'Loop de agente e modo Conductor',
    zh: '代理循环和 Conductor 模式',
    ja: 'エージェントループと Conductor モード',
    ko: '에이전트 루프 및 Conductor 모드',
    ar: 'حلقة الوكيل ووضع Conductor',
    hi: 'एजेंट लूप और Conductor मोड',
    tr: 'Ajan döngüsü ve Conductor modu',
  },
  'manual.unifiedAgent': {
    en: 'Unified Agent Interface',
    es: 'Interfaz de agente unificada',
    fr: 'Interface d’agent unifiée',
    de: 'Einheitliche Agentenoberfläche',
    pt: 'Interface unificada de agentes',
    zh: '统一代理界面',
    ja: '統合エージェントインターフェイス',
    ko: '통합 에이전트 인터페이스',
    ar: 'واجهة الوكيل الموحدة',
    hi: 'एकीकृत एजेंट इंटरफेस',
    tr: 'Birleşik ajan arayüzü',
  },
  'manual.aiWebView': {
    en: 'AI WebView',
    es: 'AI WebView',
    fr: 'AI WebView',
    de: 'AI WebView',
    pt: 'AI WebView',
    zh: 'AI WebView',
    ja: 'AI WebView',
    ko: 'AI WebView',
    ar: 'AI WebView',
    hi: 'AI WebView',
    tr: 'AI WebView',
  },
  'manual.p2pCollaborate': {
    en: 'P2P Collaboration',
    es: 'Colaboración P2P',
    fr: 'Collaboration P2P',
    de: 'P2P-Zusammenarbeit',
    pt: 'Colaboração P2P',
    zh: 'P2P 协作',
    ja: 'P2P コラボレーション',
    ko: 'P2P 협업',
    ar: 'تعاون P2P',
    hi: 'P2P सहयोग',
    tr: 'P2P iş birliği',
  },
  'manual.videoEditor': {
    en: 'Video Editor',
    es: 'Editor de video',
    fr: 'Editeur vidéo',
    de: 'Videoeditor',
    pt: 'Editor de video',
    zh: '视频编辑器',
    ja: 'ビデオエディター',
    ko: '비디오 편집기',
    ar: 'محرر الفيديو',
    hi: 'वीडियो संपादक',
    tr: 'Video düzenleyici',
  },
  'manual.pictureEditor': {
    en: 'Picture Editor',
    es: 'Editor de imágenes',
    fr: 'Editeur d’images',
    de: 'Bildeditor',
    pt: 'Editor de imagens',
    zh: '图片编辑器',
    ja: '画像エディター',
    ko: '이미지 편집기',
    ar: 'محرر الصور',
    hi: 'चित्र संपादक',
    tr: 'Resim düzenleyici',
  },
  'manual.docCreator': {
    en: 'Doc Creator',
    es: 'Creador de documentos',
    fr: 'Créateur de documents',
    de: 'Dokument-Ersteller',
    pt: 'Criador de documentos',
    zh: '文档创建器',
    ja: 'ドキュメント作成',
    ko: '문서 생성기',
    ar: 'منشئ المستندات',
    hi: 'दस्तावेज़ निर्माता',
    tr: 'Belge oluşturucu',
  },
  'manual.agentsHub': {
    en: 'Agents LLM/API Hub',
    es: 'Centro de agentes LLM/API',
    fr: 'Hub agents LLM/API',
    de: 'Agenten-LLM/API-Hub',
    pt: 'Hub de agentes LLM/API',
    zh: '代理 LLM/API 中心',
    ja: 'エージェント LLM/API ハブ',
    ko: '에이전트 LLM/API 허브',
    ar: 'مركز وكلاء LLM/API',
    hi: 'एजेंट LLM/API हब',
    tr: 'Ajanlar LLM/API merkezi',
  },
  'manual.catalog': {
    en: 'Model Catalog',
    es: 'Catálogo de modelos',
    fr: 'Catalogue de modèles',
    de: 'Modellkatalog',
    pt: 'Catálogo de modelos',
    zh: '模型目录',
    ja: 'モデルカタログ',
    ko: '모델 카탈로그',
    ar: 'كتالوج النماذج',
    hi: 'मॉडल कैटलॉग',
    tr: 'Model kataloğu',
  },
  'manual.usingManual': {
    en: 'Using the Manual',
    es: 'Uso del manual',
    fr: 'Utiliser le manuel',
    de: 'Das Handbuch verwenden',
    pt: 'Como usar o manual',
    zh: '使用手册',
    ja: 'マニュアルの使い方',
    ko: '매뉴얼 사용',
    ar: 'استخدام الدليل',
    hi: 'मैनुअल का उपयोग',
    tr: 'Kılavuzu kullanma',
  },
  'manual.webAgent': {
    en: 'Web Agent',
    es: 'Agente web',
    fr: 'Agent web',
    de: 'Web-Agent',
    pt: 'Agente web',
    zh: '网页代理',
    ja: 'Web エージェント',
    ko: '웹 에이전트',
    ar: 'وكيل الويب',
    hi: 'वेब एजेंट',
    tr: 'Web ajanı',
  },
  'manual.colosseum': {
    en: 'AI Colosseum',
    es: 'Coliseo de IA',
    fr: 'Colisée IA',
    de: 'KI-Kolosseum',
    pt: 'Coliseu de IA',
    zh: 'AI 竞技场',
    ja: 'AI コロッセオ',
    ko: 'AI 콜로세움',
    ar: 'كولوسيوم الذكاء الاصطناعي',
    hi: 'AI कोलोसियम',
    tr: 'AI Colosseum',
  },
  'manual.roleBadges': {
    en: 'Role Badge Certification',
    es: 'Certificación de insignias de rol',
    fr: 'Certification des badges de rôle',
    de: 'Rollenabzeichen-Zertifizierung',
    pt: 'Certificação de emblemas de função',
    zh: '角色徽章认证',
    ja: 'ロールバッジ認定',
    ko: '역할 배지 인증',
    ar: 'اعتماد شارات الدور',
    hi: 'भूमिका बैज प्रमाणन',
    tr: 'Rol rozeti sertifikası',
  },
  'manual.savingsMeter': {
    en: 'Savings Meter & Work Ledger',
    es: 'Medidor de ahorros y libro de trabajo',
    fr: 'Compteur d’économies et registre de travail',
    de: 'Einsparungsanzeige und Arbeitsprotokoll',
    pt: 'Medidor de economia e registro de trabalho',
    zh: '节省计量器和工作账本',
    ja: '節約メーターと作業台帳',
    ko: '절감 미터 및 작업 원장',
    ar: 'مقياس التوفير وسجل العمل',
    hi: 'बचत मीटर और कार्य लेजर',
    tr: 'Tasarruf ölçer ve çalışma defteri',
  },
  'manual.ollamaStatus': {
    en: 'Global Ollama Status Bar',
    es: 'Barra global de estado de Ollama',
    fr: 'Barre d’état globale Ollama',
    de: 'Globale Ollama-Statusleiste',
    pt: 'Barra global de status do Ollama',
    zh: '全局 Ollama 状态栏',
    ja: 'グローバル Ollama ステータスバー',
    ko: '전역 Ollama 상태 표시줄',
    ar: 'شريط حالة Ollama العام',
    hi: 'वैश्विक Ollama स्थिति पट्टी',
    tr: 'Genel Ollama durum çubuğu',
  },
  'manual.policyEngine': {
    en: 'Agent Command Policy Engine',
    es: 'Motor de políticas de comandos de agente',
    fr: 'Moteur de politiques des commandes d’agent',
    de: 'Richtlinien-Engine für Agentenbefehle',
    pt: 'Motor de políticas de comandos de agente',
    zh: '代理命令策略引擎',
    ja: 'エージェントコマンドポリシーエンジン',
    ko: '에이전트 명령 정책 엔진',
    ar: 'محرك سياسات أوامر الوكيل',
    hi: 'एजेंट कमांड नीति इंजन',
    tr: 'Ajan komut ilke motoru',
  },
};

const appAdditions = {
  'app.tab.editor': { en: 'Video Editor', es: 'Editor de video', fr: 'Editeur vidéo', de: 'Videoeditor', pt: 'Editor de video', zh: '视频编辑器', ja: 'ビデオエディター', ko: '비디오 편집기', ar: 'محرر الفيديو', hi: 'वीडियो संपादक', tr: 'Video düzenleyici' },
  'app.tab.editorSub': { en: 'Session Polish', es: 'Pulido de sesión', fr: 'Finition de session', de: 'Sitzungsfeinschliff', pt: 'Polimento de sessão', zh: '会话润色', ja: 'セッション仕上げ', ko: '세션 다듬기', ar: 'تحسين الجلسة', hi: 'सत्र परिष्करण', tr: 'Oturum iyileştirme' },
  'app.tab.editorTitle': { en: 'AI-assisted video editor for polishing and publishing recorded sessions', es: 'Editor de video asistido por IA para pulir y publicar sesiones grabadas', fr: 'Editeur vidéo assisté par IA pour finaliser et publier des sessions enregistrées', de: 'KI-gestützter Videoeditor zum Verfeinern und Veröffentlichen aufgezeichneter Sitzungen', pt: 'Editor de video com IA para polir e publicar sessões gravadas', zh: '用于润色和发布录制会话的 AI 辅助视频编辑器', ja: '録画セッションを仕上げて公開する AI 支援ビデオエディター', ko: '녹화 세션을 다듬고 게시하는 AI 보조 비디오 편집기', ar: 'محرر فيديو بمساعدة الذكاء الاصطناعي لتحسين الجلسات المسجلة ونشرها', hi: 'रिकॉर्ड किए गए सत्रों को परिष्कृत और प्रकाशित करने के लिए AI-सहायता प्राप्त वीडियो संपादक', tr: 'Kaydedilmiş oturumları düzenleyip yayınlamak için AI destekli video düzenleyici' },
  'app.tab.piceditor': { en: 'Picture Editor', es: 'Editor de imágenes', fr: 'Editeur d’images', de: 'Bildeditor', pt: 'Editor de imagens', zh: '图片编辑器', ja: '画像エディター', ko: '이미지 편집기', ar: 'محرر الصور', hi: 'चित्र संपादक', tr: 'Resim düzenleyici' },
  'app.tab.piceditorSub': { en: 'Image Studio', es: 'Estudio de imagen', fr: 'Studio image', de: 'Bildstudio', pt: 'Estúdio de imagem', zh: '图像工作室', ja: '画像スタジオ', ko: '이미지 스튜디오', ar: 'استوديو الصور', hi: 'छवि स्टूडियो', tr: 'Görsel stüdyosu' },
  'app.tab.piceditorTitle': { en: 'Simple image editor: crop, text, adjustments, resize, and platform presets', es: 'Editor simple de imágenes: recorte, texto, ajustes, cambio de tamaño y presets de plataforma', fr: 'Editeur d’images simple : recadrage, texte, réglages, redimensionnement et préréglages de plateformes', de: 'Einfacher Bildeditor: Zuschneiden, Text, Anpassungen, Größenänderung und Plattform-Voreinstellungen', pt: 'Editor de imagens simples: corte, texto, ajustes, redimensionamento e presets de plataforma', zh: '简单图片编辑器：裁剪、文字、调整、缩放和平台预设', ja: 'シンプルな画像エディター: 切り抜き、テキスト、調整、サイズ変更、プラットフォームプリセット', ko: '간단한 이미지 편집기: 자르기, 텍스트, 조정, 크기 변경, 플랫폼 프리셋', ar: 'محرر صور بسيط: قص ونص وتعديلات وتغيير حجم وإعدادات منصات', hi: 'सरल छवि संपादक: क्रॉप, टेक्स्ट, समायोजन, आकार बदलना और प्लेटफ़ॉर्म प्रीसेट', tr: 'Basit resim düzenleyici: kırpma, metin, ayarlar, boyutlandırma ve platform hazır ayarları' },
  'app.tab.doccreator': { en: 'Doc Creator', es: 'Creador de documentos', fr: 'Créateur de documents', de: 'Dokument-Ersteller', pt: 'Criador de documentos', zh: '文档创建器', ja: 'ドキュメント作成', ko: '문서 생성기', ar: 'منشئ المستندات', hi: 'दस्तावेज़ निर्माता', tr: 'Belge oluşturucu' },
  'app.tab.doccreatorSub': { en: 'Documents & Diagrams', es: 'Documentos y diagramas', fr: 'Documents et diagrammes', de: 'Dokumente und Diagramme', pt: 'Documentos e diagramas', zh: '文档和图表', ja: 'ドキュメントと図表', ko: '문서 및 다이어그램', ar: 'مستندات ومخططات', hi: 'दस्तावेज़ और आरेख', tr: 'Belgeler ve diyagramlar' },
  'app.tab.doccreatorTitle': { en: 'AI-driven document and schematic creator with multi-profile PIN protection', es: 'Creador de documentos y esquemas con IA y protección PIN por perfil', fr: 'Créateur de documents et schémas par IA avec protection PIN multi-profils', de: 'KI-gestützter Dokument- und Schaltplanersteller mit Multi-Profil-PIN-Schutz', pt: 'Criador de documentos e esquemas com IA e proteção PIN por perfil', zh: '带多配置文件 PIN 保护的 AI 文档和示意图创建器', ja: '複数プロファイル PIN 保護付き AI 文書・図面作成ツール', ko: '다중 프로필 PIN 보호가 있는 AI 기반 문서 및 도식 생성기', ar: 'منشئ مستندات ومخططات بالذكاء الاصطناعي مع حماية PIN متعددة الملفات', hi: 'मल्टी-प्रोफ़ाइल PIN सुरक्षा वाला AI संचालित दस्तावेज़ और स्कीमैटिक निर्माता', tr: 'Çok profilli PIN korumalı AI destekli belge ve şema oluşturucu' },
  'app.tab.folderwatchers': { en: 'Folder Watchers', es: 'Vigilantes de carpetas', fr: 'Surveillance de dossiers', de: 'Ordnerwächter', pt: 'Monitores de pastas', zh: '文件夹监视器', ja: 'フォルダー監視', ko: '폴더 감시기', ar: 'مراقبو المجلدات', hi: 'फ़ोल्डर वॉचर', tr: 'Klasör izleyiciler' },
  'app.tab.folderwatchersSub': { en: 'Automated Drops', es: 'Entregas automatizadas', fr: 'Dépôts automatisés', de: 'Automatisierte Ablagen', pt: 'Envios automatizados', zh: '自动投放', ja: '自動ドロップ', ko: '자동 드롭', ar: 'إسقاطات آلية', hi: 'स्वचालित ड्रॉप', tr: 'Otomatik bırakmalar' },
  'app.tab.folderwatchersTitle': { en: 'Automated pipelines from local file system drops', es: 'Pipelines automatizados desde archivos soltados en carpetas locales', fr: 'Pipelines automatisés depuis des dépôts de fichiers locaux', de: 'Automatisierte Pipelines aus lokalen Dateiablagen', pt: 'Pipelines automatizados a partir de arquivos locais', zh: '从本地文件夹投放触发自动化流水线', ja: 'ローカルファイルのドロップから自動パイプラインを実行', ko: '로컬 파일 드롭에서 자동 파이프라인 실행', ar: 'خطوط معالجة آلية من إسقاطات ملفات محلية', hi: 'स्थानीय फ़ाइल ड्रॉप से स्वचालित पाइपलाइन', tr: 'Yerel dosya bırakmalarından otomatik işlem hatları' },
  'app.tab.colosseum': { en: 'AI Colosseum', es: 'Coliseo de IA', fr: 'Colisée IA', de: 'KI-Kolosseum', pt: 'Coliseu de IA', zh: 'AI 竞技场', ja: 'AI コロッセオ', ko: 'AI 콜로세움', ar: 'كولوسيوم الذكاء الاصطناعي', hi: 'AI कोलोसियम', tr: 'AI Colosseum' },
  'app.tab.colosseumSub': { en: 'Cognitive Arena', es: 'Arena cognitiva', fr: 'Arène cognitive', de: 'Kognitive Arena', pt: 'Arena cognitiva', zh: '认知竞技场', ja: '認知アリーナ', ko: '인지 경기장', ar: 'ساحة معرفية', hi: 'संज्ञानात्मक अखाड़ा', tr: 'Bilişsel arena' },
  'app.tab.colosseumTitle': { en: 'AI Colosseum - calibrate AI agents through competitive games and cognitive pressure testing', es: 'Coliseo de IA: calibra agentes de IA con juegos competitivos y pruebas cognitivas', fr: 'Colisée IA : calibrez les agents IA par des jeux compétitifs et des tests cognitifs', de: 'KI-Kolosseum: KI-Agenten durch Spiele und kognitive Belastungstests kalibrieren', pt: 'Coliseu de IA: calibre agentes com jogos competitivos e testes cognitivos', zh: 'AI 竞技场 - 通过竞技游戏和认知压力测试校准 AI 代理', ja: 'AI コロッセオ - 競技ゲームと認知負荷テストで AI エージェントを調整', ko: 'AI 콜로세움 - 경쟁 게임과 인지 압력 테스트로 AI 에이전트 보정', ar: 'كولوسيوم الذكاء الاصطناعي - عاير الوكلاء عبر الألعاب والاختبارات المعرفية', hi: 'AI कोलोसियम - प्रतिस्पर्धी खेलों और संज्ञानात्मक दबाव परीक्षण से एजेंट कैलिब्रेट करें', tr: 'AI Colosseum - rekabetçi oyunlar ve bilişsel baskı testleriyle ajanları kalibre edin' },
  'app.tab.p2pSub': { en: 'P2P Session', es: 'Sesión P2P', fr: 'Session P2P', de: 'P2P-Sitzung', pt: 'Sessão P2P', zh: 'P2P 会话', ja: 'P2P セッション', ko: 'P2P 세션', ar: 'جلسة P2P', hi: 'P2P सत्र', tr: 'P2P oturumu' },
  'app.tab.p2pTitle': { en: 'Collaborate - real-time encrypted P2P session with human chat and shared agent chat', es: 'Colabora: sesión P2P cifrada en tiempo real con chat humano y chat de agente compartido', fr: 'Collaborer : session P2P chiffrée en temps réel avec chat humain et agent partagé', de: 'Zusammenarbeiten: verschlüsselte P2P-Echtzeitsitzung mit Menschenchat und gemeinsamem Agentenchat', pt: 'Colabore: sessão P2P criptografada em tempo real com chat humano e agente compartilhado', zh: '协作 - 实时加密 P2P 会话，包含人工聊天和共享代理聊天', ja: 'コラボレーション - 人間チャットと共有エージェントチャット付きのリアルタイム暗号化 P2P セッション', ko: '협업 - 사람 채팅과 공유 에이전트 채팅이 있는 실시간 암호화 P2P 세션', ar: 'تعاون - جلسة P2P مشفرة فورية مع دردشة بشرية ودردشة وكيل مشتركة', hi: 'सहयोग - मानव चैट और साझा एजेंट चैट वाला रीयल-टाइम एन्क्रिप्टेड P2P सत्र', tr: 'İş birliği - insan sohbeti ve paylaşılan ajan sohbetiyle gerçek zamanlı şifreli P2P oturumu' },
  'app.tab.webviewSub': { en: 'Shared Browser', es: 'Navegador compartido', fr: 'Navigateur partagé', de: 'Geteilter Browser', pt: 'Navegador compartilhado', zh: '共享浏览器', ja: '共有ブラウザー', ko: '공유 브라우저', ar: 'متصفح مشترك', hi: 'साझा ब्राउज़र', tr: 'Paylaşılan tarayıcı' },
  'app.tab.webviewTitle': { en: 'AI WebView - shared browser where you and the AI co-navigate the web together', es: 'AI WebView: navegador compartido para navegar junto con la IA', fr: 'AI WebView : navigateur partagé où vous et l’IA naviguez ensemble', de: 'AI WebView: geteilter Browser, in dem Sie und die KI gemeinsam navigieren', pt: 'AI WebView: navegador compartilhado para navegar junto com a IA', zh: 'AI WebView - 你和 AI 共同浏览网页的共享浏览器', ja: 'AI WebView - あなたと AI が一緒に Web を移動する共有ブラウザー', ko: 'AI WebView - 사용자와 AI가 함께 탐색하는 공유 브라우저', ar: 'AI WebView - متصفح مشترك تتنقل فيه أنت والذكاء الاصطناعي معا', hi: 'AI WebView - साझा ब्राउज़र जहाँ आप और AI साथ में वेब नेविगेट करते हैं', tr: 'AI WebView - sizin ve AI’ın web’de birlikte gezindiği paylaşılan tarayıcı' },
  'app.cat.createTitle': { en: 'Create - Music Studio, Voice Studio, Video Editor, Doc Extractor, and Growth Engine', es: 'Crear: Music Studio, Voice Studio, Editor de video, Extractor de documentos y motor de crecimiento', fr: 'Créer : Music Studio, Voice Studio, éditeur vidéo, extracteur de documents et moteur de croissance', de: 'Erstellen: Music Studio, Voice Studio, Videoeditor, Dokumentextraktor und Growth Engine', pt: 'Criar: Music Studio, Voice Studio, editor de video, extrator de documentos e motor de crescimento', zh: '创建 - 音乐工作室、语音工作室、视频编辑器、文档提取器和增长引擎', ja: '作成 - Music Studio、Voice Studio、ビデオエディター、文書抽出、成長エンジン', ko: '제작 - 음악 스튜디오, 보이스 스튜디오, 비디오 편집기, 문서 추출기, 성장 엔진', ar: 'إنشاء - استوديو الموسيقى والصوت ومحرر الفيديو ومستخرج المستندات ومحرك النمو', hi: 'बनाएं - Music Studio, Voice Studio, वीडियो संपादक, दस्तावेज़ एक्सट्रैक्टर और ग्रोथ इंजन', tr: 'Oluştur - Music Studio, Voice Studio, video düzenleyici, belge çıkarıcı ve büyüme motoru' },
  'app.cat.buildTitle': { en: 'Build - AI IDE, Skill Builder, Swarm, Scheduler, and automation workspaces', es: 'Construir: IDE de IA, Skill Builder, Swarm, Scheduler y automatización', fr: 'Construire : IDE IA, Skill Builder, Swarm, Scheduler et automatisation', de: 'Bauen: KI-IDE, Skill Builder, Swarm, Scheduler und Automatisierung', pt: 'Construir: IDE de IA, Skill Builder, Swarm, Scheduler e automação', zh: '构建 - AI IDE、Skill Builder、Swarm、Scheduler 和自动化工作区', ja: '構築 - AI IDE、Skill Builder、Swarm、Scheduler、自動化ワークスペース', ko: '빌드 - AI IDE, Skill Builder, Swarm, Scheduler 및 자동화 작업 공간', ar: 'بناء - IDE الذكاء الاصطناعي وSkill Builder وSwarm وScheduler ومساحات الأتمتة', hi: 'बिल्ड - AI IDE, Skill Builder, Swarm, Scheduler और ऑटोमेशन कार्यस्थान', tr: 'İnşa - AI IDE, Skill Builder, Swarm, Scheduler ve otomasyon çalışma alanları' },
  'app.cat.platformTitle': { en: 'Platform - AI connections, model catalog, settings, and infrastructure', es: 'Plataforma: conexiones de IA, catálogo de modelos, ajustes e infraestructura', fr: 'Plateforme : connexions IA, catalogue de modèles, paramètres et infrastructure', de: 'Plattform: KI-Verbindungen, Modellkatalog, Einstellungen und Infrastruktur', pt: 'Plataforma: conexões de IA, catálogo de modelos, configurações e infraestrutura', zh: '平台 - AI 连接、模型目录、设置和基础设施', ja: 'プラットフォーム - AI 接続、モデルカタログ、設定、インフラ', ko: '플랫폼 - AI 연결, 모델 카탈로그, 설정 및 인프라', ar: 'المنصة - اتصالات الذكاء الاصطناعي وكتالوج النماذج والإعدادات والبنية التحتية', hi: 'प्लेटफ़ॉर्म - AI कनेक्शन, मॉडल कैटलॉग, सेटिंग्स और आधारभूत संरचना', tr: 'Platform - AI bağlantıları, model kataloğu, ayarlar ve altyapı' },
  'app.workflowPrefsTitle': { en: 'Workflow Preferences - configure routing mode, intent, priority, and modules', es: 'Preferencias de flujo: configura enrutamiento, intención, prioridad y módulos', fr: 'Préférences de workflow : routage, intention, priorité et modules', de: 'Workflow-Einstellungen: Routing, Absicht, Priorität und Module konfigurieren', pt: 'Preferências de fluxo: configure roteamento, intenção, prioridade e módulos', zh: '工作流偏好 - 配置路由模式、意图、优先级和模块', ja: 'ワークフロー設定 - ルーティング、意図、優先度、モジュールを設定', ko: '워크플로 기본 설정 - 라우팅 모드, 의도, 우선순위 및 모듈 구성', ar: 'تفضيلات سير العمل - إعداد التوجيه والهدف والأولوية والوحدات', hi: 'वर्कफ़्लो प्राथमिकताएँ - रूटिंग मोड, इरादा, प्राथमिकता और मॉड्यूल कॉन्फ़िगर करें', tr: 'İş akışı tercihleri - yönlendirme, amaç, öncelik ve modülleri yapılandır' },
  'app.cameraTitle': { en: 'Camera - capture the More AI window and save as PNG', es: 'Cámara: captura la ventana de More AI y guárdala como PNG', fr: 'Caméra : capturer la fenêtre More AI et enregistrer en PNG', de: 'Kamera: More AI-Fenster aufnehmen und als PNG speichern', pt: 'Câmera: capture a janela do More AI e salve como PNG', zh: '相机 - 捕获 More AI 窗口并保存为 PNG', ja: 'カメラ - More AI ウィンドウをキャプチャして PNG で保存', ko: '카메라 - More AI 창을 캡처하여 PNG로 저장', ar: 'الكاميرا - التقط نافذة More AI واحفظها كملف PNG', hi: 'कैमरा - More AI विंडो कैप्चर करें और PNG के रूप में सहेजें', tr: 'Kamera - More AI penceresini yakala ve PNG olarak kaydet' },
  'app.cameraBusy': { en: 'Capturing...', es: 'Capturando...', fr: 'Capture...', de: 'Aufnahme...', pt: 'Capturando...', zh: '正在捕获...', ja: 'キャプチャ中...', ko: '캡처 중...', ar: 'جار الالتقاط...', hi: 'कैप्चर हो रहा है...', tr: 'Yakalanıyor...' },
  'app.cameraSaved': { en: 'Screenshot saved.', es: 'Captura guardada.', fr: 'Capture enregistrée.', de: 'Screenshot gespeichert.', pt: 'Captura salva.', zh: '截图已保存。', ja: 'スクリーンショットを保存しました。', ko: '스크린샷이 저장되었습니다.', ar: 'تم حفظ لقطة الشاشة.', hi: 'स्क्रीनशॉट सहेजा गया।', tr: 'Ekran görüntüsü kaydedildi.' },
  'app.cameraFailed': { en: 'Camera capture failed. Try again after the window finishes loading.', es: 'Falló la captura. Inténtalo de nuevo cuando termine de cargar la ventana.', fr: 'La capture a échoué. Réessayez après le chargement de la fenêtre.', de: 'Aufnahme fehlgeschlagen. Versuchen Sie es erneut, wenn das Fenster fertig geladen ist.', pt: 'A captura falhou. Tente novamente após a janela terminar de carregar.', zh: '捕获失败。请在窗口加载完成后重试。', ja: 'キャプチャに失敗しました。ウィンドウの読み込み後に再試行してください。', ko: '캡처에 실패했습니다. 창 로딩이 끝난 후 다시 시도하세요.', ar: 'فشل الالتقاط. حاول مرة أخرى بعد اكتمال تحميل النافذة.', hi: 'कैमरा कैप्चर विफल रहा। विंडो लोड होने के बाद फिर कोशिश करें।', tr: 'Kamera yakalama başarısız oldu. Pencere yüklendikten sonra tekrar deneyin.' },
  'app.cameraSaveTitle': { en: 'Save Screenshot', es: 'Guardar captura', fr: 'Enregistrer la capture', de: 'Screenshot speichern', pt: 'Salvar captura', zh: '保存截图', ja: 'スクリーンショットを保存', ko: '스크린샷 저장', ar: 'حفظ لقطة الشاشة', hi: 'स्क्रीनशॉट सहेजें', tr: 'Ekran görüntüsünü kaydet' },
  'app.homeScreen': { en: 'Home Screen', es: 'Pantalla de inicio', fr: 'Ecran d’accueil', de: 'Startbildschirm', pt: 'Tela inicial', zh: '主屏幕', ja: 'ホーム画面', ko: '홈 화면', ar: 'الشاشة الرئيسية', hi: 'होम स्क्रीन', tr: 'Ana ekran' },
  'app.homeScreenTitle': { en: 'Home Screen - return to the launch screen to switch your workspace role and filter visible features', es: 'Pantalla de inicio: vuelve a la pantalla inicial para cambiar el rol y filtrar funciones visibles', fr: 'Ecran d’accueil : revenir au lancement pour changer de rôle et filtrer les fonctions visibles', de: 'Startbildschirm: zur Startansicht zurückkehren, um Rolle und sichtbare Funktionen zu ändern', pt: 'Tela inicial: volte para trocar a função e filtrar recursos visíveis', zh: '主屏幕 - 返回启动屏幕以切换工作区角色并筛选可见功能', ja: 'ホーム画面 - 起動画面に戻り、役割と表示機能を切り替えます', ko: '홈 화면 - 시작 화면으로 돌아가 역할과 표시 기능을 전환합니다', ar: 'الشاشة الرئيسية - ارجع إلى شاشة التشغيل لتبديل الدور وتصفية الميزات', hi: 'होम स्क्रीन - कार्यक्षेत्र भूमिका बदलने और सुविधाएँ फ़िल्टर करने के लिए लॉन्च स्क्रीन पर लौटें', tr: 'Ana ekran - rolünüzü değiştirmek ve görünen özellikleri filtrelemek için başlangıca dönün' },
  'app.brainTitle': { en: 'Brain - open the Central Brain panel to orchestrate actions across all tabs and configure DugBee active intelligence', es: 'Brain: abre el panel Central Brain para orquestar acciones y configurar la inteligencia activa de DugBee', fr: 'Brain : ouvrir Central Brain pour orchestrer les onglets et configurer l’intelligence active de DugBee', de: 'Brain: Central Brain öffnen, Aktionen orchestrieren und DugBees aktive Intelligenz konfigurieren', pt: 'Brain: abra o Central Brain para orquestrar ações e configurar a inteligência ativa do DugBee', zh: 'Brain - 打开 Central Brain 面板以编排所有标签并配置 DugBee 的主动智能', ja: 'Brain - Central Brain パネルを開き、全タブの動作と DugBee の能動知能を設定します', ko: 'Brain - Central Brain 패널을 열어 모든 탭의 작업을 조율하고 DugBee 지능을 구성합니다', ar: 'Brain - افتح لوحة Central Brain لتنسيق الإجراءات وتكوين ذكاء DugBee النشط', hi: 'Brain - सभी टैब में कार्रवाइयों को व्यवस्थित करने और DugBee की सक्रिय बुद्धि कॉन्फ़िगर करने के लिए Central Brain खोलें', tr: 'Brain - tüm sekmelerde eylemleri düzenlemek ve DugBee zekasını ayarlamak için Central Brain panelini açın' },
  'app.supportCoffee': { en: 'Buy Me a Coffee', es: 'Invítame un café', fr: 'M’offrir un café', de: 'Kauf mir einen Kaffee', pt: 'Pague-me um café', zh: '请我喝咖啡', ja: 'コーヒーで支援', ko: '커피 후원하기', ar: 'اشتر لي قهوة', hi: 'मुझे कॉफ़ी पिलाएँ', tr: 'Bana kahve ısmarla' },
  'app.supportGithub': { en: 'GitHub Sponsors', es: 'Patrocinadores de GitHub', fr: 'Sponsors GitHub', de: 'GitHub Sponsors', pt: 'GitHub Sponsors', zh: 'GitHub 赞助', ja: 'GitHub Sponsors', ko: 'GitHub Sponsors', ar: 'رعاة GitHub', hi: 'GitHub Sponsors', tr: 'GitHub Sponsors' },
  'app.supportCoffeeTitle': { en: 'Buy Me a Coffee - support Doug Trier continued development of More AI by Trier OS', es: 'Invítame un café: apoya el desarrollo continuo de More AI by Trier OS', fr: 'M’offrir un café : soutenir le développement continu de More AI by Trier OS', de: 'Kauf mir einen Kaffee: unterstütze die Weiterentwicklung von More AI by Trier OS', pt: 'Pague-me um café: apoie o desenvolvimento contínuo do More AI by Trier OS', zh: '请我喝咖啡 - 支持 More AI by Trier OS 的持续开发', ja: 'コーヒーで支援 - More AI by Trier OS の継続開発を支援', ko: '커피 후원 - More AI by Trier OS의 지속 개발 지원', ar: 'اشتر لي قهوة - ادعم التطوير المستمر لـ More AI by Trier OS', hi: 'मुझे कॉफ़ी पिलाएँ - More AI by Trier OS के निरंतर विकास का समर्थन करें', tr: 'Bana kahve ısmarla - More AI by Trier OS geliştirmesini destekle' },
  'app.supportGithubTitle': { en: 'GitHub Sponsors - sponsor More AI by Trier OS on GitHub to support development', es: 'GitHub Sponsors: patrocina More AI by Trier OS en GitHub', fr: 'Sponsors GitHub : sponsoriser More AI by Trier OS sur GitHub', de: 'GitHub Sponsors: More AI by Trier OS auf GitHub unterstützen', pt: 'GitHub Sponsors: patrocine More AI by Trier OS no GitHub', zh: 'GitHub 赞助 - 在 GitHub 上赞助 More AI by Trier OS', ja: 'GitHub Sponsors - GitHub で More AI by Trier OS を支援', ko: 'GitHub Sponsors - GitHub에서 More AI by Trier OS 후원', ar: 'رعاة GitHub - ادعم More AI by Trier OS على GitHub', hi: 'GitHub Sponsors - GitHub पर More AI by Trier OS को प्रायोजित करें', tr: 'GitHub Sponsors - GitHub’da More AI by Trier OS projesini destekle' },
  'app.aboutAria': { en: 'About More AI by Trier OS', es: 'Acerca de More AI by Trier OS', fr: 'A propos de More AI by Trier OS', de: 'Über More AI by Trier OS', pt: 'Sobre o More AI by Trier OS', zh: '关于 More AI by Trier OS', ja: 'More AI by Trier OS について', ko: 'More AI by Trier OS 정보', ar: 'حول More AI by Trier OS', hi: 'More AI by Trier OS के बारे में', tr: 'More AI by Trier OS hakkında' },
  'app.aboutTitle': { en: 'About More AI by Trier OS - version info and credits', es: 'Acerca de More AI by Trier OS: versión y créditos', fr: 'A propos de More AI by Trier OS : version et crédits', de: 'Über More AI by Trier OS: Version und Credits', pt: 'Sobre o More AI by Trier OS: versão e créditos', zh: '关于 More AI by Trier OS - 版本信息和鸣谢', ja: 'More AI by Trier OS について - バージョン情報とクレジット', ko: 'More AI by Trier OS 정보 - 버전 및 크레딧', ar: 'حول More AI by Trier OS - معلومات الإصدار والاعتمادات', hi: 'More AI by Trier OS के बारे में - संस्करण और श्रेय', tr: 'More AI by Trier OS hakkında - sürüm bilgisi ve katkılar' },
  'app.languageCycleAria': { en: 'Cycle language', es: 'Cambiar idioma', fr: 'Changer de langue', de: 'Sprache wechseln', pt: 'Alternar idioma', zh: '切换语言', ja: '言語を切り替え', ko: '언어 전환', ar: 'تبديل اللغة', hi: 'भाषा बदलें', tr: 'Dili değiştir' },
  'app.manualTitleLong': { en: 'Manual - open the full in-app documentation covering every feature', es: 'Manual: abre la documentación completa de la aplicación', fr: 'Manuel : ouvrir la documentation complète intégrée', de: 'Handbuch: vollständige In-App-Dokumentation öffnen', pt: 'Manual: abra a documentação completa do app', zh: '手册 - 打开涵盖所有功能的应用内完整文档', ja: 'マニュアル - 全機能を網羅するアプリ内ドキュメントを開く', ko: '매뉴얼 - 모든 기능을 다루는 앱 내 문서 열기', ar: 'الدليل - افتح الوثائق الكاملة داخل التطبيق', hi: 'मैनुअल - सभी सुविधाओं वाला पूरा इन-ऐप दस्तावेज़ खोलें', tr: 'Kılavuz - tüm özellikleri kapsayan uygulama içi belgeleri aç' },
  'app.loadingWorkspace': { en: 'Loading workspace...', es: 'Cargando espacio de trabajo...', fr: 'Chargement de l’espace de travail...', de: 'Arbeitsbereich wird geladen...', pt: 'Carregando área de trabalho...', zh: '正在加载工作区...', ja: 'ワークスペースを読み込み中...', ko: '작업 공간 로딩 중...', ar: 'جار تحميل مساحة العمل...', hi: 'कार्यस्थान लोड हो रहा है...', tr: 'Çalışma alanı yükleniyor...' },
  'app.tab.musicTitle': { en: 'Generate AI music and audio using local or cloud models', es: 'Genera música y audio con IA usando modelos locales o en la nube', fr: 'Générer de la musique et de l’audio IA avec des modèles locaux ou cloud', de: 'KI-Musik und Audio mit lokalen oder Cloud-Modellen erzeugen', pt: 'Gere música e áudio com IA usando modelos locais ou em nuvem', zh: '使用本地或云模型生成 AI 音乐和音频', ja: 'ローカルまたはクラウドモデルで AI 音楽と音声を生成', ko: '로컬 또는 클라우드 모델로 AI 음악과 오디오 생성', ar: 'أنشئ موسيقى وصوتا بالذكاء الاصطناعي باستخدام نماذج محلية أو سحابية', hi: 'स्थानीय या क्लाउड मॉडल से AI संगीत और ऑडियो बनाएं', tr: 'Yerel veya bulut modelleriyle AI müzik ve ses üret' },
  'app.tab.voiceTitle': { en: 'Clone voices, generate speech, and manage voice profiles', es: 'Clona voces, genera habla y administra perfiles de voz', fr: 'Cloner des voix, générer la parole et gérer les profils vocaux', de: 'Stimmen klonen, Sprache erzeugen und Sprachprofile verwalten', pt: 'Clone vozes, gere fala e gerencie perfis de voz', zh: '克隆声音、生成语音并管理语音配置文件', ja: '音声をクローンし、音声を生成し、音声プロファイルを管理', ko: '음성을 복제하고 음성을 생성하며 음성 프로필 관리', ar: 'استنسخ الأصوات وأنشئ الكلام وأدر ملفات الصوت', hi: 'आवाज़ें क्लोन करें, भाषण बनाएं और वॉइस प्रोफ़ाइल प्रबंधित करें', tr: 'Sesleri klonla, konuşma üret ve ses profillerini yönet' },
  'app.tab.growthTitle': { en: 'SEO pipelines, content repurposing, quality scoring, and distribution packages', es: 'Pipelines SEO, reutilización de contenido, puntuación de calidad y paquetes de distribución', fr: 'Pipelines SEO, réutilisation de contenu, score qualité et packages de diffusion', de: 'SEO-Pipelines, Content-Umnutzung, Qualitätsbewertung und Vertriebspakete', pt: 'Pipelines de SEO, reaproveitamento de conteúdo, pontuação de qualidade e pacotes de distribuição', zh: 'SEO 流水线、内容再利用、质量评分和分发包', ja: 'SEO パイプライン、コンテンツ再利用、品質スコア、配布パッケージ', ko: 'SEO 파이프라인, 콘텐츠 재활용, 품질 점수 및 배포 패키지', ar: 'مسارات SEO وإعادة توظيف المحتوى وتقييم الجودة وحزم التوزيع', hi: 'SEO पाइपलाइन, कंटेंट पुनः उपयोग, गुणवत्ता स्कोरिंग और वितरण पैकेज', tr: 'SEO işlem hatları, içerik yeniden kullanımı, kalite puanı ve dağıtım paketleri' },
  'app.tab.docextractorTitle': { en: 'Extract structured data from documents into Excel spreadsheets', es: 'Extrae datos estructurados de documentos a hojas de cálculo Excel', fr: 'Extraire des données structurées de documents vers Excel', de: 'Strukturierte Daten aus Dokumenten in Excel-Tabellen extrahieren', pt: 'Extraia dados estruturados de documentos para planilhas Excel', zh: '从文档中提取结构化数据到 Excel 表格', ja: '文書から構造化データを抽出して Excel に出力', ko: '문서에서 구조화 데이터를 추출하여 Excel 스프레드시트로 저장', ar: 'استخرج البيانات المنظمة من المستندات إلى جداول Excel', hi: 'दस्तावेज़ों से संरचित डेटा Excel स्प्रेडशीट में निकालें', tr: 'Belgelerden yapılandırılmış verileri Excel tablolarına çıkar' },
  'app.tab.ideTitle': { en: 'AI-assisted code editor with file explorer, terminal, and multi-model coding assistant', es: 'Editor de código con IA, explorador de archivos, terminal y asistente multimodelo', fr: 'Editeur de code IA avec explorateur, terminal et assistant multi-modèles', de: 'KI-Codeeditor mit Datei-Explorer, Terminal und Multi-Modell-Assistent', pt: 'Editor de código com IA, explorador de arquivos, terminal e assistente multimodelo', zh: '带文件浏览器、终端和多模型编码助手的 AI 代码编辑器', ja: 'ファイルエクスプローラー、ターミナル、多モデル支援付き AI コードエディター', ko: '파일 탐색기, 터미널, 다중 모델 코딩 도우미가 있는 AI 코드 편집기', ar: 'محرر كود بمساعدة الذكاء الاصطناعي مع مستكشف ملفات ومحطة ومساعد متعدد النماذج', hi: 'फ़ाइल एक्सप्लोरर, टर्मिनल और मल्टी-मॉडल कोडिंग सहायक वाला AI कोड संपादक', tr: 'Dosya gezgini, terminal ve çok modelli kodlama asistanı olan AI kod düzenleyici' },
  'app.tab.skillsTitle': { en: 'Build, validate, compile, and run reusable AI Skill programs', es: 'Crea, valida, compila y ejecuta programas reutilizables de AI Skill', fr: 'Créer, valider, compiler et exécuter des programmes AI Skill réutilisables', de: 'Wiederverwendbare AI-Skill-Programme erstellen, prüfen, kompilieren und ausführen', pt: 'Crie, valide, compile e execute programas AI Skill reutilizáveis', zh: '构建、验证、编译并运行可复用的 AI Skill 程序', ja: '再利用可能な AI Skill プログラムを作成、検証、コンパイル、実行', ko: '재사용 가능한 AI Skill 프로그램 빌드, 검증, 컴파일 및 실행', ar: 'أنشئ وتحقق وصرّف وشغّل برامج AI Skill قابلة لإعادة الاستخدام', hi: 'पुनः उपयोग योग्य AI Skill प्रोग्राम बनाएं, सत्यापित करें, कंपाइल करें और चलाएं', tr: 'Yeniden kullanılabilir AI Skill programları oluştur, doğrula, derle ve çalıştır' },
  'app.tab.orchestraTitle': { en: 'Four specialised agents - Researcher, Writer, Critic, Publisher - run sequentially', es: 'Cuatro agentes especializados - investigador, redactor, crítico y publicador - se ejecutan en secuencia', fr: 'Quatre agents spécialisés - chercheur, rédacteur, critique, éditeur - s’exécutent en séquence', de: 'Vier spezialisierte Agenten - Recherche, Schreiben, Kritik, Veröffentlichung - laufen nacheinander', pt: 'Quatro agentes especializados - pesquisador, escritor, crítico e publicador - rodam em sequência', zh: '四个专用代理 - 研究、写作、评论、发布 - 按顺序运行', ja: '4 つの専門エージェント - 調査、執筆、批評、公開 - が順番に実行', ko: '네 전문 에이전트 - 조사자, 작성자, 비평가, 게시자 - 순차 실행', ar: 'أربعة وكلاء متخصصين - باحث وكاتب وناقد وناشر - يعملون بالتتابع', hi: 'चार विशेष एजेंट - शोधकर्ता, लेखक, समीक्षक, प्रकाशक - क्रम से चलते हैं', tr: 'Dört uzman ajan - araştırmacı, yazar, eleştirmen, yayıncı - sırayla çalışır' },
  'app.tab.swarmTitle': { en: 'Decompose a goal into parallel agent branches; Conductor merges and Verifier scores', es: 'Divide un objetivo en ramas paralelas; Conductor fusiona y Verifier puntúa', fr: 'Décomposer un objectif en branches parallèles; Conductor fusionne et Verifier note', de: 'Ein Ziel in parallele Agenten-Zweige zerlegen; Conductor führt zusammen und Verifier bewertet', pt: 'Divida um objetivo em ramos paralelos; Conductor mescla e Verifier pontua', zh: '将目标分解为并行代理分支；Conductor 合并，Verifier 评分', ja: '目標を並列エージェント分岐に分解し、Conductor が統合し Verifier が採点', ko: '목표를 병렬 에이전트 분기로 분해하고 Conductor가 병합, Verifier가 평가', ar: 'قسّم الهدف إلى فروع وكلاء متوازية؛ يدمج Conductor ويقيّم Verifier', hi: 'लक्ष्य को समानांतर एजेंट शाखाओं में बाँटें; Conductor मर्ज करता है और Verifier स्कोर देता है', tr: 'Hedefi paralel ajan dallarına ayır; Conductor birleştirir, Verifier puanlar' },
  'app.tab.schedulerTitle': { en: 'Schedule workflows on a recurring cron expression with approval gates and circuit breakers', es: 'Programa flujos con cron recurrente, aprobaciones y cortacircuitos', fr: 'Planifier des workflows cron récurrents avec validations et coupe-circuits', de: 'Workflows per Cron wiederholen, mit Freigaben und Schutzschaltern', pt: 'Agende fluxos por cron recorrente com aprovações e disjuntores', zh: '使用重复 cron 表达式、审批门和断路器调度工作流', ja: '定期 cron、承認ゲート、サーキットブレーカーでワークフローをスケジュール', ko: '반복 cron, 승인 게이트, 회로 차단기로 워크플로 예약', ar: 'جدول سير العمل بتعبير cron متكرر مع بوابات موافقة وقواطع أمان', hi: 'स्वीकृति गेट और सर्किट ब्रेकर के साथ आवर्ती cron पर वर्कफ़्लो शेड्यूल करें', tr: 'Onay kapıları ve devre kesicilerle yinelenen cron iş akışları planla' },
  'app.tab.multiappTitle': { en: 'Chain internal workers and external apps into governed, hashed workflows', es: 'Encadena trabajadores internos y apps externas en flujos gobernados y con hash', fr: 'Chaîner des workers internes et apps externes dans des workflows gouvernés et hachés', de: 'Interne Worker und externe Apps zu gesteuerten, gehashten Workflows verketten', pt: 'Encadeie workers internos e apps externos em fluxos governados e com hash', zh: '将内部工作器和外部应用串联为受治理、带哈希的工作流', ja: '内部ワーカーと外部アプリを統制されたハッシュ付きワークフローに連結', ko: '내부 워커와 외부 앱을 관리되고 해시된 워크플로로 연결', ar: 'اربط العمال الداخليين والتطبيقات الخارجية في سير عمل محكوم ومجزأ', hi: 'आंतरिक वर्कर और बाहरी ऐप्स को शासित, हैश किए गए वर्कफ़्लो में जोड़ें', tr: 'İç çalışanları ve harici uygulamaları yönetilen, hashlenmiş iş akışlarına bağla' },
  'app.tab.playbooksTitle': { en: 'Self-optimizing YAML playbooks - compile, analyze, and parallelize execution plans', es: 'Playbooks YAML autooptimizados: compila, analiza y paraleliza planes', fr: 'Playbooks YAML auto-optimisés : compiler, analyser et paralléliser les plans', de: 'Selbstoptimierende YAML-Playbooks: Pläne kompilieren, analysieren und parallelisieren', pt: 'Playbooks YAML auto-otimizáveis: compile, analise e paralelize planos', zh: '自优化 YAML 剧本 - 编译、分析并并行化执行计划', ja: '自己最適化 YAML プレイブック - 実行計画をコンパイル、分析、並列化', ko: '자가 최적화 YAML 플레이북 - 실행 계획 컴파일, 분석, 병렬화', ar: 'Playbooks YAML ذاتية التحسين - صرّف وحلل ووازِ خطط التنفيذ', hi: 'स्वयं-अनुकूल YAML प्लेबुक - निष्पादन योजनाएँ कंपाइल, विश्लेषित और समानांतर करें', tr: 'Kendini optimize eden YAML playbookları - yürütme planlarını derle, analiz et, paralelleştir' },
  'app.tab.agentsTitle': { en: 'Configure AI model connections, MCP tools, bridge nodes, and external apps', es: 'Configura conexiones de modelos, herramientas MCP, nodos bridge y apps externas', fr: 'Configurer modèles IA, outils MCP, noeuds bridge et apps externes', de: 'KI-Modellverbindungen, MCP-Tools, Bridge-Knoten und externe Apps konfigurieren', pt: 'Configure conexões de modelos, ferramentas MCP, nós bridge e apps externas', zh: '配置 AI 模型连接、MCP 工具、桥接节点和外部应用', ja: 'AI モデル接続、MCP ツール、ブリッジノード、外部アプリを設定', ko: 'AI 모델 연결, MCP 도구, 브리지 노드, 외부 앱 구성', ar: 'اضبط اتصالات النماذج وأدوات MCP وعقد الجسر والتطبيقات الخارجية', hi: 'AI मॉडल कनेक्शन, MCP टूल, ब्रिज नोड और बाहरी ऐप्स कॉन्फ़िगर करें', tr: 'AI model bağlantıları, MCP araçları, köprü düğümleri ve harici uygulamaları yapılandır' },
  'app.tab.catalogTitle': { en: 'Unified curated catalog of supported API models with pricing and capabilities', es: 'Catálogo unificado de modelos API compatibles con precios y capacidades', fr: 'Catalogue unifié des modèles API pris en charge avec prix et capacités', de: 'Einheitlicher Katalog unterstützter API-Modelle mit Preisen und Fähigkeiten', pt: 'Catálogo unificado de modelos API suportados com preços e capacidades', zh: '受支持 API 模型的统一精选目录，含价格和能力', ja: '対応 API モデルの統合カタログ、価格と機能付き', ko: '지원 API 모델의 통합 큐레이션 카탈로그와 가격 및 기능', ar: 'كتالوج موحد للنماذج المدعومة مع الأسعار والقدرات', hi: 'मूल्य और क्षमताओं सहित समर्थित API मॉडल का एकीकृत कैटलॉग', tr: 'Desteklenen API modellerinin fiyat ve yetenekleriyle birleşik kataloğu' },
  'app.tab.settingsTitle': { en: 'Manage API keys, local models, services, and application preferences', es: 'Administra claves API, modelos locales, servicios y preferencias', fr: 'Gérer clés API, modèles locaux, services et préférences', de: 'API-Schlüssel, lokale Modelle, Dienste und Einstellungen verwalten', pt: 'Gerencie chaves API, modelos locais, serviços e preferências', zh: '管理 API 密钥、本地模型、服务和应用偏好', ja: 'API キー、ローカルモデル、サービス、アプリ設定を管理', ko: 'API 키, 로컬 모델, 서비스 및 앱 기본 설정 관리', ar: 'إدارة مفاتيح API والنماذج المحلية والخدمات والتفضيلات', hi: 'API कुंजियाँ, स्थानीय मॉडल, सेवाएँ और ऐप प्राथमिकताएँ प्रबंधित करें', tr: 'API anahtarları, yerel modeller, hizmetler ve uygulama tercihlerini yönet' },
  'app.tab.emailrepTitle': { en: 'Local-first DMARC monitoring, domain reputation scoring, and email authentication analysis', es: 'Monitoreo DMARC local, reputación de dominio y análisis de autenticación', fr: 'Surveillance DMARC locale, réputation de domaine et analyse d’authentification', de: 'Lokales DMARC-Monitoring, Domain-Reputation und E-Mail-Authentifizierung', pt: 'Monitoramento DMARC local, reputação de domínio e análise de autenticação', zh: '本地优先 DMARC 监控、域名声誉评分和邮件认证分析', ja: 'ローカル優先 DMARC 監視、ドメイン評価、メール認証分析', ko: '로컬 우선 DMARC 모니터링, 도메인 평판 점수, 이메일 인증 분석', ar: 'مراقبة DMARC محلية وتقييم سمعة النطاق وتحليل مصادقة البريد', hi: 'लोकल-फ़र्स्ट DMARC निगरानी, डोमेन प्रतिष्ठा स्कोरिंग और ईमेल प्रमाणीकरण विश्लेषण', tr: 'Yerel öncelikli DMARC izleme, alan adı itibarı puanı ve e-posta kimlik doğrulama analizi' },
  'app.tab.manualTitle': { en: 'User manual and documentation', es: 'Manual de usuario y documentación', fr: 'Manuel utilisateur et documentation', de: 'Benutzerhandbuch und Dokumentation', pt: 'Manual do usuário e documentação', zh: '用户手册和文档', ja: 'ユーザーマニュアルとドキュメント', ko: '사용자 매뉴얼 및 문서', ar: 'دليل المستخدم والوثائق', hi: 'उपयोगकर्ता मैनुअल और दस्तावेज़', tr: 'Kullanıcı kılavuzu ve belgeler' },
  'app.languageCycleTitle': { en: 'Language: {{language}} - click to cycle', es: 'Idioma: {{language}} - haz clic para cambiar', fr: 'Langue : {{language}} - cliquez pour changer', de: 'Sprache: {{language}} - zum Wechseln klicken', pt: 'Idioma: {{language}} - clique para alternar', zh: '语言：{{language}} - 点击切换', ja: '言語: {{language}} - クリックして切り替え', ko: '언어: {{language}} - 클릭하여 전환', ar: 'اللغة: {{language}} - انقر للتبديل', hi: 'भाषा: {{language}} - बदलने के लिए क्लिक करें', tr: 'Dil: {{language}} - değiştirmek için tıkla' },
  'app.localLlm': { en: 'Local LLM', es: 'LLM local', fr: 'LLM local', de: 'Lokales LLM', pt: 'LLM local', zh: '本地 LLM', ja: 'ローカル LLM', ko: '로컬 LLM', ar: 'LLM محلي', hi: 'स्थानीय LLM', tr: 'Yerel LLM' },
  'app.dismissFirstRunAria': { en: 'Dismiss first-run AI setup notice', es: 'Descartar aviso inicial de configuración de IA', fr: 'Fermer l’avis de configuration IA initiale', de: 'Ersteinrichtungs-Hinweis für KI schließen', pt: 'Dispensar aviso inicial de configuração de IA', zh: '关闭首次运行 AI 设置提示', ja: '初回 AI 設定通知を閉じる', ko: '첫 실행 AI 설정 알림 닫기', ar: 'إغلاق إشعار إعداد الذكاء الاصطناعي الأول', hi: 'पहली बार AI सेटअप सूचना बंद करें', tr: 'İlk AI kurulum bildirimini kapat' },
};

const manualBodyAdditions = {
  ai: '<p>The <strong>AI Registry</strong> is where More AI manages local and cloud model connections. Use it to enable models, verify API endpoints, inspect provider health, and choose which models appear in Chat, DugBee, IDE, Swarm, and other workspaces.</p><h3>What to check first</h3><ul><li><strong>Local</strong> - Ollama models run on your machine and stay private.</li><li><strong>Cloud/API</strong> - OpenAI-compatible providers use your own API keys.</li><li><strong>Catalog</strong> - browse supported models, pricing, context limits, and capabilities before adding them.</li></ul>',
  voice: '<p><strong>Voice Studio</strong> covers speech, voice conversion, vocal separation, and sound effects. It is separate from chat model setup so DugBee, COE, and creative voice workflows can be warmed and tested independently.</p><h3>Main flows</h3><ul><li>Generate speech for DugBee and narration.</li><li>Separate vocals and stems from audio files.</li><li>Train or use voice profiles where supported.</li><li>Test real-time voice changer and sound effects.</li></ul>',
  manual: '<p>The <strong>Manual</strong> is a searchable in-app guide for the current build. Use the sidebar search to find a feature, then use the Open button on a section to jump directly to the matching workspace.</p><h3>Language behavior</h3><p>The Manual follows the selected app language. If a translated section is missing, More AI falls back to English so the page remains usable while the language audit flags the gap.</p>',
  webview: '<p><strong>AI WebView</strong> is the shared browser workspace where the user and AI can inspect the same page context. It supports screen-aware commands, evidence gathering, and controlled browsing workflows without silently acting on external pages.</p><h3>Safety model</h3><p>Drafting and analysis stay inside More AI unless the user explicitly approves an external action.</p>',
  p2p: '<p><strong>P2P Collaborate</strong> creates a real-time collaboration surface with human chat, shared agent chat, local model routing, and project memory. It is designed for direct peer sessions while keeping workspace content under user control.</p><h3>What is shared</h3><p>Chat text, selected agent prompts, files, audio, model output, and workspace content are controlled by the session settings and are not sent through Nostr relays by the signaling layer.</p>',
  editor: '<p>The <strong>Video Editor</strong> polishes recorded sessions for publishing. Use it to prepare clips, clean up session output, and move finished media toward export workflows.</p><h3>Typical use</h3><p>Open a recording, review the session, apply edits, and export the version you want to share.</p>',
  piceditor: '<p>The <strong>Picture Editor</strong> is a practical image workspace for crop, text, resize, adjustments, and platform presets. It also connects to local image generation when a supported backend is available.</p><h3>Typical use</h3><p>Load an image, make edits, choose a preset size, and export the finished asset.</p>',
  doccreator: '<p><strong>Doc Creator</strong> builds documents, diagrams, and schematic-style artifacts from structured prompts. It is intended for planning docs, instructions, diagrams, and generated documentation workflows.</p><h3>Security</h3><p>Multi-profile PIN protection keeps profile-specific document settings separated.</p>',
  agents: '<p>The <strong>Agents LLM/API</strong> hub centralizes model connections, MCP tools, bridge nodes, and external app configuration. Use it when a workspace needs a new model, endpoint, tool server, or integration.</p><h3>Best practice</h3><p>Verify a connection before using it in a workflow, then keep only the models and tools you trust enabled.</p>',
  catalog: '<p>The <strong>Model Catalog</strong> is the curated index of supported API and local models. It shows provider, pricing, context length, capabilities, and whether a model is suitable for text, vision, reasoning, or other workflows.</p><h3>Typical use</h3><p>Search or filter the catalog, inspect a model, then add it to the registry for use in Chat and other workspaces.</p>',
  webagent: '<p>The <strong>Web Agent</strong> is a governed browsing and research workspace. It launches browser tasks, records evidence, tracks actions, and can export proof reports for review.</p><h3>Safety model</h3><p>High-risk browser actions require approval. The action log and proof log document what happened during the session.</p>',
  adversary: '<p>The <strong>Adversary</strong> workspace runs red-team style checks against prompts, workflows, and agent behavior. Use it to pressure-test assumptions, identify weak spots, and improve safety before relying on an automation.</p><h3>Typical use</h3><p>Run an adversarial pass before shipping a workflow, then fold the findings back into the prompt, policy, or playbook.</p>',
  briefing: '<p>The <strong>Briefing</strong> workspace prepares a concise daily view of the information you care about. It can combine local context, configured sources, and model summaries into a morning-ready digest.</p><h3>Typical use</h3><p>Open Briefing at the start of a work session to review priorities, risks, and relevant updates.</p>',
};

function applyLocaleAdditions() {
  const additions = { ...localeAdditions, ...appAdditions };
  for (const locale of LOCALES) {
    const file = path.join(I18N_DIR, `${locale}.json`);
    const data = readJson(file);
    let changed = false;
    for (const [key, values] of Object.entries(additions)) {
      if (data[key] === undefined) {
        data[key] = values[locale] ?? values.en;
        changed = true;
      }
    }
    if (changed) writeJson(file, data);
    console.log(`${locale}.json ${changed ? 'updated' : 'already current'}`);
  }
}

function applyManualBodyAdditions() {
  const enFile = path.join(I18N_DIR, 'manual_body_en.json');
  const manualEn = readJson(enFile);

  if (manualEn.welcome) {
    manualEn.welcome = manualEn.welcome
      .replace(/<h3>What's new in v1\.1\.0<\/h3><p>Version 1\.1\.0 adds/, '<h3>Current build highlights</h3><p>The current build includes')
      .replace(/Every part of the app, including this entire Manual, is fully translated\./, 'The interface and Manual are maintained across all supported languages, with audits used to catch missing coverage.');
  }

  for (const [key, value] of Object.entries(manualBodyAdditions)) {
    if (manualEn[key] === undefined) manualEn[key] = value;
  }
  writeJson(enFile, manualEn);

  for (const locale of MANUAL_LOCALES.filter(code => code !== 'en')) {
    const file = path.join(I18N_DIR, `manual_body_${locale}.json`);
    const data = readJson(file);
    let changed = false;
    for (const key of Object.keys(manualEn)) {
      if (data[key] === undefined) {
        data[key] = manualEn[key];
        changed = true;
      }
    }
    if (changed) writeJson(file, data);
    console.log(`manual_body_${locale}.json ${changed ? 'updated' : 'already current'}`);
  }
}

applyLocaleAdditions();
applyManualBodyAdditions();
console.log('Language wrap content sync complete.');
