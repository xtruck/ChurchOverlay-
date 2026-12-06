/**
 * ARCHITECTURE.md section 141.1: prevents accidental mid-service window close
 * while the microphone is actively listening. Pure helper kept free of
 * Electron imports so it is directly unit-testable in plain Node.
 */

export type CloseGuardInput = {
  readonly micRunning: boolean
  readonly forceQuit: boolean
}

export function shouldPromptBeforeClose(state: CloseGuardInput): boolean {
  return state.micRunning && !state.forceQuit
}

export type ClosePromptCopy = {
  readonly title: string
  readonly message: string
  readonly detail: string
  readonly cancelLabel: string
  readonly quitLabel: string
}

export function closePromptCopy(language: "en" | "fr"): ClosePromptCopy {
  if (language === "fr") {
    return {
      title: "Culte en cours",
      message: "Le micro est actuellement actif. Voulez-vous vraiment fermer ChurchOverlay ?",
      detail: "Fermer l'application interrompra immédiatement la détection et l'overlay.",
      cancelLabel: "Rester ouvert",
      quitLabel: "Fermer quand même",
    }
  }
  return {
    title: "Service in progress",
    message: "The microphone is currently listening. Close ChurchOverlay anyway?",
    detail: "Closing the app will immediately stop live verse detection and the overlay.",
    cancelLabel: "Stay open",
    quitLabel: "Close anyway",
  }
}
