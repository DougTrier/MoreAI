#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

const sectionsByLocale = {
  ar: [
    '<h3>التجربة الأولى وصدق العتاد</h3><p>عند أول تشغيل، يقدم DugBee سطراً قصيراً وواضحاً عن قدرات الجهاز استناداً إلى فحص العتاد والنماذج. يوصف إعداد CPU-only أو BitNet-safe بأنه ذكاء اصطناعي محلي خفيف. ويوصف إعداد GPU أو النماذج المحلية الأقوى بأنه أكثر قدرة. وتُشرح مسارات الإنترنت/API الاختيارية على أنها تحت تحكم المستخدم وقد تتطلب مفاتيح مزود أو تكاليف حساب.</p>',
    '<h3>وضع الهدوء</h3><p>إذا طلبت من DugBee أن يكون هادئاً، يتوقف عن الكلام فوراً، ويلغي الكلام المنتظر، ويوقف تحيات البدء، وتحيات التبويبات، وتعليقات اللعب، والتلميحات، والتنبيهات، وأي سرد غير مطلوب. يبقى DugBee هادئاً حتى تنادي DugBee صراحةً مرة أخرى، أو تنقر عنصر تحكم خاصاً به، أو تعيد تمكين كلام/تعليقات DugBee من Settings.</p>',
  ],
  de: [
    '<h3>Erster Eindruck und Hardware-Ehrlichkeit</h3><p>Beim ersten Start gibt DugBee eine kurze, klare Fähigkeitszeile aus dem Hardware- und Modellscan. Ein CPU-only- oder BitNet-sicheres Setup wird als leichte lokale KI beschrieben. Ein stärkeres GPU- oder lokales Modell-Setup wird als leistungsfähiger beschrieben. Optionale Online/API-Wege werden als benutzergesteuert erklärt und können Provider-Schlüssel oder Kontokosten erfordern.</p>',
    '<h3>Ruhemodus</h3><p>Wenn Sie DugBee bitten, ruhig zu sein, stoppt DugBee sofort die Sprachausgabe, verwirft wartende Sprache und unterbindet proaktive Startgrüße, Tab-Grüße, Spielkommentare, Hinweise, Nudges und unerwünschte Erzählung. DugBee bleibt ruhig, bis Sie DugBee ausdrücklich wieder aufrufen, ein DugBee-Steuerelement anklicken oder DugBee-Sprache/Kommentar in Settings wieder aktivieren.</p>',
  ],
  es: [
    '<h3>Primera experiencia y honestidad de hardware</h3><p>En el primer inicio, DugBee muestra una frase breve y clara sobre lo que permite el hardware y el escaneo de modelos. Una configuración solo CPU o segura para BitNet se describe como IA local ligera. Una configuración con GPU o modelos locales más fuertes se describe como más capaz. Las rutas opcionales en línea/API se explican como controladas por el usuario y pueden requerir claves de proveedor o costos de cuenta.</p>',
    '<h3>Modo silencioso</h3><p>Si pides a DugBee que esté en silencio, DugBee deja de hablar de inmediato, cancela la voz en cola y detiene saludos de inicio, saludos de pestañas, comentarios de juego, pistas, avisos y narración no solicitada. DugBee permanece en silencio hasta que lo llames explícitamente otra vez, pulses un control de DugBee o vuelvas a activar voz/comentarios de DugBee en Settings.</p>',
  ],
  fr: [
    '<h3>Première expérience et honnêteté matérielle</h3><p>Au premier lancement, DugBee donne une courte phrase claire sur les capacités issues de l’analyse du matériel et des modèles. Une configuration CPU-only ou compatible BitNet est décrite comme une IA locale légère. Une configuration avec GPU ou modèles locaux plus forts est décrite comme plus capable. Les chemins en ligne/API optionnels sont présentés comme contrôlés par l’utilisateur et peuvent nécessiter des clés fournisseur ou des coûts de compte.</p>',
    '<h3>Mode silencieux</h3><p>Si vous demandez à DugBee d’être silencieux, DugBee arrête immédiatement de parler, annule la parole en file d’attente et coupe les salutations de démarrage, salutations d’onglet, commentaires de jeu, indices, relances et narration non sollicitée. DugBee reste silencieux jusqu’à ce que vous l’appeliez explicitement, cliquiez sur un contrôle DugBee ou réactiviez la parole/commentaire DugBee dans Settings.</p>',
  ],
  hi: [
    '<h3>पहला अनुभव और hardware honesty</h3><p>पहली launch पर DugBee hardware और model scan से एक छोटा, साफ capability line दिखाता है। CPU-only या BitNet-safe setup को lightweight local AI बताया जाता है। मजबूत GPU या local-model setup को ज्यादा capable बताया जाता है। वैकल्पिक online/API routes user-controlled बताए जाते हैं और provider keys या account costs मांग सकते हैं।</p>',
    '<h3>Quiet mode</h3><p>अगर आप DugBee को quiet रहने को कहते हैं, तो DugBee तुरंत बोलना बंद करता है, queued speech cancel करता है, और proactive startup greetings, tab greetings, game banter, hints, nudges और unsolicited narration रोक देता है। DugBee तब तक quiet रहता है जब तक आप DugBee को स्पष्ट रूप से फिर से न बुलाएँ, DugBee control न क्लिक करें, या Settings में DugBee speech/commentary फिर से enable न करें।</p>',
  ],
  ja: [
    '<h3>初回体験とハードウェアの正直な説明</h3><p>初回起動時、DugBee はハードウェアとモデルのスキャン結果から短く分かりやすい能力説明を表示します。CPU-only または BitNet-safe の構成は軽量なローカル AI として説明します。より強い GPU やローカルモデル構成は、より高機能な環境として説明します。任意のオンライン/API 経路はユーザーが制御するものとして説明し、プロバイダーキーやアカウント費用が必要になる場合があります。</p>',
    '<h3>静音モード</h3><p>DugBee に静かにしてほしいと頼むと、DugBee はすぐに発話を止め、待機中の音声をキャンセルし、起動時の挨拶、タブ挨拶、ゲーム中の軽い会話、ヒント、促し、不要なナレーションを止めます。DugBee は、あなたが明示的に DugBee を再度呼ぶ、DugBee の操作をクリックする、または Settings で DugBee の音声/コメントを再有効化するまで静かなままです。</p>',
  ],
  ko: [
    '<h3>첫 경험과 하드웨어 정직성</h3><p>첫 실행 시 DugBee는 하드웨어와 모델 스캔 결과를 바탕으로 짧고 쉬운 능력 설명을 보여 줍니다. CPU-only 또는 BitNet-safe 구성은 가벼운 로컬 AI로 설명합니다. 더 강한 GPU나 로컬 모델 구성은 더 많은 일을 할 수 있는 환경으로 설명합니다. 선택적 온라인/API 경로는 사용자가 제어하는 것으로 설명하며, 제공자 키나 계정 비용이 필요할 수 있습니다.</p>',
    '<h3>조용한 모드</h3><p>DugBee에게 조용히 하라고 요청하면 DugBee는 즉시 말하기를 멈추고 대기 중인 음성을 취소하며 시작 인사, 탭 인사, 게임 중 말걸기, 힌트, 넛지, 요청하지 않은 설명을 중단합니다. DugBee는 사용자가 명시적으로 다시 DugBee를 부르거나, DugBee 컨트롤을 클릭하거나, Settings에서 DugBee 음성/코멘트를 다시 켤 때까지 조용히 유지됩니다.</p>',
  ],
  pt: [
    '<h3>Primeira experiência e honestidade de hardware</h3><p>No primeiro início, DugBee mostra uma frase curta e clara sobre as capacidades com base na varredura de hardware e modelos. Uma configuração apenas CPU ou segura para BitNet é descrita como IA local leve. Uma configuração com GPU ou modelos locais mais fortes é descrita como mais capaz. Rotas online/API opcionais são explicadas como controladas pelo usuário e podem exigir chaves de provedor ou custos de conta.</p>',
    '<h3>Modo silencioso</h3><p>Se você pedir para DugBee ficar quieto, DugBee para de falar imediatamente, cancela a fala enfileirada e interrompe cumprimentos de início, cumprimentos de abas, comentários de jogo, dicas, avisos e narração não solicitada. DugBee permanece quieto até você chamar DugBee explicitamente de novo, clicar em um controle do DugBee ou reativar fala/comentários do DugBee em Settings.</p>',
  ],
  tr: [
    '<h3>İlk deneyim ve donanım dürüstlüğü</h3><p>İlk açılışta DugBee, donanım ve model taramasından kısa ve anlaşılır bir yetenek cümlesi verir. CPU-only veya BitNet-safe kurulum hafif yerel yapay zeka olarak açıklanır. Daha güçlü GPU veya yerel model kurulumu daha yetenekli olarak açıklanır. İsteğe bağlı online/API yolları kullanıcı kontrolünde anlatılır ve sağlayıcı anahtarları ya da hesap maliyetleri gerektirebilir.</p>',
    '<h3>Sessiz mod</h3><p>DugBee’ye sessiz olmasını söylerseniz DugBee hemen konuşmayı durdurur, sıradaki konuşmayı iptal eder ve proaktif açılış selamlarını, sekme selamlarını, oyun sohbetini, ipuçlarını, dürtmeleri ve istenmeyen anlatımı keser. DugBee, siz açıkça DugBee’yi tekrar çağırana, bir DugBee kontrolüne tıklayana veya Settings içinde DugBee konuşma/yorumunu yeniden açana kadar sessiz kalır.</p>',
  ],
  zh: [
    '<h3>首次体验和硬件诚实说明</h3><p>首次启动时，DugBee 会根据硬件和模型扫描给出一句简短清楚的能力说明。CPU-only 或 BitNet-safe 配置会被说明为轻量级本地 AI。更强的 GPU 或本地模型配置会被说明为能力更强。可选的在线/API 路径会说明为由用户控制，并且可能需要提供商密钥或账户费用。</p>',
    '<h3>安静模式</h3><p>如果你要求 DugBee 保持安静，DugBee 会立即停止说话，取消排队语音，并停止主动启动问候、标签页问候、游戏闲聊、提示、提醒和未经请求的旁白。DugBee 会一直保持安静，直到你明确再次呼叫 DugBee、点击 DugBee 控件，或在 Settings 中重新启用 DugBee 语音/评论。</p>',
  ],
};

for (const [locale, sections] of Object.entries(sectionsByLocale)) {
  const file = path.join(root, 'src', 'i18n', `manual_body_${locale}.json`);
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  const marker = sections[0].slice(0, sections[0].indexOf('</h3>') + 5);

  if (!body.dugbee.includes(marker)) {
    const firstParagraphEnd = body.dugbee.indexOf('</p>');
    if (firstParagraphEnd === -1) {
      throw new Error(`Cannot find DugBee intro paragraph in ${file}`);
    }
    body.dugbee = [
      body.dugbee.slice(0, firstParagraphEnd + 4),
      ...sections,
      body.dugbee.slice(firstParagraphEnd + 4),
    ].join('');
  }

  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  console.log(`Updated manual_body_${locale}.json`);
}
