# After running this script, validate all i18n JSON files using the validation command in AGENTS.md before committing.
import os

def main():
    path = 'src/i18n/en.json'
    with open(path, 'r', encoding='utf-8') as f:
        text = f.read()

    items = '''  "swarm.templates.title": "Swarm Templates",
  "swarm.templates.launch": "Launch",
  "swarm.templates.customize": "Customize",
  "swarm.templates.lanes": "{{count}} lanes",
  "swarm.templates.collapse": "Collapse",
  "swarm.templates.expand": "Templates"
}'''
    if 'swarm.templates.title' not in text:
        text = text.rstrip().rstrip('}') + ',\n' + items
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
    
    print("Updated en.json")

if __name__ == '__main__':
    main()
