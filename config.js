// Bourke family dashboard settings.
// Change names or colours here. Nothing private goes in this file:
// the events and lists live in Google, behind the family code.

window.LBP_CONFIG = {
  // Paste the Google Apps Script web app address here after setup
  // (it ends in /exec). Leave it empty to see the dashboard with sample events.
  endpoint: "https://script.google.com/macros/s/AKfycby1pJaSxFq5UkQYOib3KkhqWlgD-19oCgJ-QOFuElz0xEcnrF9jG-e2g3e0zCZXCNIZ/exec",

  people: [
    { name: "Ava",  color: "#F6C9D8", ink: "#5A3A45", strong: "#9A4A66", tick: "#E79AB5" },
    { name: "Luka", color: "#F9B872", ink: "#5A3510", strong: "#A4520E", tick: "#F08A3C", aliases: ["Luca"] },
    { name: "Lee",  color: "#C8E8C8", ink: "#3F4A3F", strong: "#3E7A44", tick: "#6FB878" },
    { name: "Lisa", color: "#DCCFF2", ink: "#4A3D63", strong: "#6A4FA3", tick: "#A98BDD" }
  ],

  // Events with no name at the start of the title
  family: { name: "Family", color: "#C6DDF5", ink: "#36475A", strong: "#3B6A9A", tick: "#7FAEDD" },

  // Which people get a to-do list (in this order), plus the shopping list
  todoPeople: ["Ava", "Luka", "Lee", "Lisa"],

  refreshMinutes: 5
};
