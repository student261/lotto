// POS Web Audio Synthesizer - Realistic Retail POS Feedback
class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  init() {
    if (!this.ctx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) {
        this.ctx = new AudioContext();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  beep() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2100, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.08);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start();
      osc.stop(this.ctx.currentTime + 0.08);
    } catch (e) {
      // Audio context might be restricted before interaction
    }
  }

  success() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      [1046.5, 1318.5, 1567.98].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.07);
        gain.gain.setValueAtTime(0.15, now + i * 0.07);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.15);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + i * 0.07);
        osc.stop(now + i * 0.07 + 0.16);
      });
    } catch (e) {}
  }

  keypad() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.05, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.03);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start();
      osc.stop(this.ctx.currentTime + 0.03);
    } catch (e) {}
  }

  alert() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(320, this.ctx.currentTime);
      gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start();
      osc.stop(this.ctx.currentTime + 0.25);
    } catch (e) {}
  }

  chime() {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.1);
        gain.gain.setValueAtTime(0.1, now + i * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.35);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + i * 0.1);
        osc.stop(now + i * 0.1 + 0.35);
      });
    } catch (e) {}
  }

  win() {
    this.success();
  }
}

export const sfx = new SoundFX();

function formatVoiceCountPhrase(count, singularNoun, pluralNoun) {
  const n = Math.max(0, Number(count) || 0);
  if (n === 0) return `zero ${pluralNoun}`;
  if (n === 1) return `1 ${singularNoun}`;
  return `${n} ${pluralNoun}`;
}

// -------------------------------------------------------------
// Voice Guidance Speech Engine (HTML5 Web Speech API)
// -------------------------------------------------------------
class VoiceGuide {
  constructor() {
    this.enabled = true;
    this.voice = null;
    this.isSpeakingError = false;
    this.init();
  }

  init() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices();
        this.voice = voices.find(v => v.lang.startsWith('en') && (v.name.includes('Natural') || v.name.includes('Google') || v.name.includes('Samantha') || v.name.includes('David') || v.name.includes('Zira'))) || voices.find(v => v.lang.startsWith('en')) || null;
      };
      loadVoices();
      if (window.speechSynthesis.onvoiceschanged !== undefined) {
        window.speechSynthesis.onvoiceschanged = loadVoices;
      }
    }
  }

  speak(text, rate = 0.95, options = {}) {
    if (!this.enabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const priority = options?.priority === 'error' ? 'error' : 'normal';
    try {
      const synth = window.speechSynthesis;
      if (priority !== 'error' && this.isSpeakingError && synth.speaking) {
        return;
      }
      synth.cancel();
      const phrases = (Array.isArray(text) ? text : [text])
        .map(p => String(p ?? '').replace(/[#\$]/g, '').replace(/\s{2,}/g, ' ').trim())
        .filter(Boolean);
      if (phrases.length === 0) return;
      this.isSpeakingError = (priority === 'error');
      phrases.forEach((phrase, idx) => {
        const utt = new SpeechSynthesisUtterance(phrase);
        utt.lang = 'en-US';
        if (this.voice) utt.voice = this.voice;
        utt.rate = rate;
        utt.pitch = 1.0;
        if (idx === phrases.length - 1) {
          utt.onend = () => { if (this.isSpeakingError && priority === 'error') this.isSpeakingError = false; };
          utt.onerror = () => { if (this.isSpeakingError && priority === 'error') this.isSpeakingError = false; };
        }
        synth.speak(utt);
      });
    } catch (e) {
      console.warn('Speech synthesis error:', e);
    }
  }

  speakError(text, rate = 0.95) {
    this.speak(text, rate, { priority: 'error' });
  }

  speakStartScanning() {
    this.speak("Start scanning barcode", 0.95);
  }

  speakScanning() {
    this.speak("Scanning", 0.95);
  }

  speakRescan() {
    this.speak("Rescan barcode", 0.95);
  }

  speakDuplicateError() {
    this.speakError("Technical error. This pack has been scanned.", 0.95);
  }

  speakInventoryUpdated() {
    this.speak("Inventory updated", 0.95);
  }

  speakBoxPrompt() {
    this.speak("Box number", 0.95);
  }

  speakBoxNumber(boxNum = 62) {
    this.speak(`Box number ${boxNum}`, 0.95);
  }

  speakEmptySlot() {
    this.speak("Some boxes are empty. Please check them.", 0.95);
  }

  speakReport() {
    this.speak("Report", 0.95);
  }

  speakUpdateInventory() {
    this.speak("Update inventory", 0.95);
  }

  speakTicket() {
    this.speak("Please check this ticket.", 0.95);
  }

  speakEmptySlotCheck(activations, emptySlots, unscannedBoxes = 0) {
    // Queue three separate utterances so TTS engines pause naturally and never run counts together.
    this.speak([
      `You have ${formatVoiceCountPhrase(activations, 'new book', 'new books')},`,
      `${formatVoiceCountPhrase(emptySlots, 'empty box', 'empty boxes')},`,
      `and ${formatVoiceCountPhrase(unscannedBoxes, 'box not scanned', 'boxes not scanned')}.`
    ], 0.95);
  }

  speakMissedTicketFixed() {
    this.speak("Missed ticket is fixed.", 0.95);
  }

  speakReadyToSell(boxNum = 63) {
    this.speak(`Box number ${boxNum} ready to sell.`, 0.95);
  }

  speakBye() {
    this.speak("Bye", 0.95);
  }
}

export const voice = new VoiceGuide();

