// Clicking the toolbar icon toggles the Google Tasks sidebar.
browser.browserAction.onClicked.addListener(() => {
  browser.sidebarAction.toggle();
});
