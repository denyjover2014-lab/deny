// Every agent on the event bus, by the name it signs its events with. The page shows them as the team.
export const ROSTER = [
  { id: 'watcher', name: 'Watcher', role: 'Sees every change in the Causal Mesh and tells the others', group: 'sense' },
  { id: 'traffic watcher', name: 'Traffic watcher', role: 'Spots queues that last on the live streets', group: 'sense' },
  { id: 'forecaster', name: 'Forecaster', role: 'Hour by hour: when streets close, the peak, when they reopen', group: 'think' },
  { id: 'risk', name: 'Risk', role: 'One risk index per district: flood, shaking, access, power', group: 'think' },
  { id: 'critic', name: 'Critic', role: 'Checks the other agents and finds what would help most', group: 'think' },
  { id: 'planner', name: 'Planner', role: 'Turns a scenario into a step-by-step plan', group: 'think' },
  { id: 'learner', name: 'Learner', role: 'Remembers what worked where, and new wordings', group: 'think' },
  { id: 'router', name: 'Router', role: 'Recomputes every route around closures', group: 'act' },
  { id: 'traffic doctor', name: 'Traffic Doctor', role: 'Tests fixes from the live street, applies the best', group: 'act' },
  { id: 'outcome', name: 'Outcome', role: 'Measures a fixed street a minute later', group: 'act' },
  { id: 'responders', name: 'Responders', role: 'Ambulance and fire-truck times to every district', group: 'act' },
  { id: 'energy', name: 'Energy', role: 'Pumps, EV chargers and shelter power', group: 'act' },
  { id: 'ems', name: 'EMS', role: 'Emergency calls to expect per hour', group: 'act' },
  { id: 'relief', name: 'Relief', role: 'Auction: road convoy, PAF helicopter or PN boat', group: 'act' },
  { id: 'evacuation', name: 'Evacuation', role: 'Sends people to open spaces, eases crowding', group: 'act' },
  { id: 'advisory', name: 'Advisory', role: 'Public alert level and bulletin', group: 'act' },
];
export const LEVELS = [
  { name: 'Normal', color: '#2f9e44' }, { name: 'Advisory', color: '#fab005' }, { name: 'Watch', color: '#f76707' }, { name: 'Warning', color: '#e03131' },
];
