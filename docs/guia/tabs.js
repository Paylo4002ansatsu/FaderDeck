const tabs = [...document.querySelectorAll('.platform-tabs [role="tab"]')];
const tablist = document.querySelector('.platform-tabs');

function selectTab(tab, updateUrl = false) {
  for (const candidate of tabs) {
    const selected = candidate === tab;
    candidate.setAttribute('aria-selected', String(selected));
    candidate.tabIndex = selected ? 0 : -1;
    const panel = document.getElementById(candidate.getAttribute('aria-controls'));
    panel.hidden = !selected;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', candidate.id);
  }
  if (updateUrl) history.replaceState(null, '', `#${tab.getAttribute('aria-controls')}`);
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab, true));
  tab.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(tab);
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    tabs[next].focus();
    selectTab(tabs[next], true);
  });
}

const initialTab = tabs.find((tab) => `#${tab.getAttribute('aria-controls')}` === location.hash);
selectTab(initialTab || tabs[0]);
tablist.hidden = false;
