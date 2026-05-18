const fs = require('fs');
const path = require('path');

const files = ['ar.json', 'de.json', 'en.json', 'es.json', 'fr.json', 'hi.json', 'ja.json', 'ko.json', 'pt.json', 'tr.json', 'zh.json'];

for (const file of files) {
  const p = path.join('g:/More AI by Trier OS/src/i18n', file);
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  
  if (!data['easyswarm.lane.error']) {
    data['easyswarm.lane.error'] = 'One assistant encountered an issue. The rest continue.';
  }
  if (!data['easyswarm.download.progress']) {
    data['easyswarm.download.progress'] = 'Downloading {{model}}... {{percent}}%';
  }
  if (!data['easyswarm.download.starting']) {
    data['easyswarm.download.starting'] = 'Preparing your AI team...';
  }
  if (!data['easyswarm.activated.summary']) {
    data['easyswarm.activated.summary'] = '{{count}} assistants active';
  }
  if (!data['vramguard.pressure']) {
    data['vramguard.pressure'] = 'Managing resources to keep your system stable.';
  }
  if (!data['vramguard.recovered']) {
    data['vramguard.recovered'] = 'Resources freed. Swarm can be restored to full power.';
  }
  if (!data['vramguard.restore']) {
    data['vramguard.restore'] = 'Restore';
  }
  
  if (!data['download.queue.started']) {
    data['download.queue.started'] = 'Preparing your AI team...';
  }
  if (!data['download.queue.progress']) {
    data['download.queue.progress'] = 'Downloading {{current}} of {{total}} models';
  }
  if (!data['download.queue.complete']) {
    data['download.queue.complete'] = 'All models ready';
  }
  if (!data['download.queue.failed']) {
    data['download.queue.failed'] = 'Download failed for {{model}}. Continuing with available models.';
  }
  if (!data['easyswarm.disklow']) {
    data['easyswarm.disklow'] = 'Insufficient disk space for required models.';
  }
  if (!data['easyswarm.api.noProviders']) {
    data['easyswarm.api.noProviders'] = 'No online providers configured.';
  }
  
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log('Updated ' + file);
}
