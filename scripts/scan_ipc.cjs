const fs = require('fs');
const path = require('path');

function getRegisteredHandlers() {
    const libPath = path.join(__dirname, '../src-tauri/src/lib.rs');
    const content = fs.readFileSync(libPath, 'utf8');
    
    const startIndex = content.lastIndexOf('tauri::generate_handler![');
    if (startIndex === -1) {
        console.error("Could not find tauri::generate_handler![");
        process.exit(1);
    }
    
    let endIndex = -1;
    let bracketCount = 0;
    
    for (let i = startIndex + 'tauri::generate_handler!['.length - 1; i < content.length; i++) {
        if (content[i] === '[') bracketCount++;
        else if (content[i] === ']') bracketCount--;
        
        if (bracketCount === 0) {
            endIndex = i;
            break;
        }
    }
    
    if (endIndex === -1) {
        console.error("Could not find closing bracket for generate_handler!");
        process.exit(1);
    }
    
    const handlerBlock = content.substring(startIndex + 'tauri::generate_handler!['.length, endIndex);
    
    const handlers = new Set();
    const lines = handlerBlock.split('\n');
    for (let line of lines) {
        line = line.trim();
        if (line.startsWith('//')) continue;
        const match = line.match(/([a-zA-Z0-9_:]+)/);
        if (match) {
            const parts = match[1].split('::');
            const commandName = parts[parts.length - 1];
            if (commandName) {
                handlers.add(commandName);
            }
        }
    }
    return handlers;
}

function scanFrontendInvokes(dir, invokes = new Set(), commandLocations = new Map()) {
    const files = fs.readdirSync(dir);
    for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            scanFrontendInvokes(fullPath, invokes, commandLocations);
        } else if (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.jsx')) {
            const content = fs.readFileSync(fullPath, 'utf8');
            // Match invoke('command_name' or invoke("command_name"
            const regex = /invoke(?:<[^>]+>)?\(\s*['"]([^'"]+)['"]/g;
            let match;
            while ((match = regex.exec(content)) !== null) {
                invokes.add(match[1]);
                if (!commandLocations.has(match[1])) {
                    commandLocations.set(match[1], []);
                }
                commandLocations.get(match[1]).push(fullPath);
            }
        }
    }
    return { invokes, commandLocations };
}

function main() {
    console.log("Scanning backend handlers...");
    const rustHandlers = getRegisteredHandlers();
    console.log(`Found ${rustHandlers.size} registered Rust handlers.`);
    
    console.log("Scanning frontend invokes...");
    const { invokes: frontendInvokes, commandLocations } = scanFrontendInvokes(path.join(__dirname, '../src'));
    console.log(`Found ${frontendInvokes.size} distinct frontend literal invokes.`);
    
    console.log("\n--- Missing Handlers (Invoked by frontend but not registered in Rust) ---");
    let missingCount = 0;
    for (const invoke of frontendInvokes) {
        if (!rustHandlers.has(invoke)) {
            missingCount++;
            console.log(`- ${invoke} (used in: ${commandLocations.get(invoke).map(p => path.basename(p)).join(', ')})`);
        }
    }
    console.log(`Total missing: ${missingCount}`);
    
}

main();