const elevenButton=document.querySelector('#eleven');
const elevenModal=document.querySelector('#eleven-modal');
const elevenTests={
  en:'Earthquake information. Magnitude five point zero near California. Hypocenter depth thirty kilometers. Source USGS.',
  ms:'Data Gempa Bumi. Gempa bumi dengan magnitud lima perpuluhan sifar berlaku di Nusa Tenggara Timur. Kedalaman hiposenter ialah tiga puluh kilometer. Sumber BMKG.',
  zh:'地震資訊，四川省發生了一次規模四點零的地震。震源深度十五點六公里。',
  es:'Preliminar. Sismo de magnitud cinco coma cero en México. Profundidad del hipocentro treinta kilómetros. Fuente SSN.',
  it:"Informazioni sul terremoto. Un terremoto di magnitudo cinque virgola zero è avvenuto a Paola, Cosenza, Italia. La profondità dell'ipocentro è di trenta chilometri. Fonte INGV."
};
elevenButton.onclick=()=>elevenModal.classList.add('open');
document.querySelector('#eleven-cancel').onclick=()=>elevenModal.classList.remove('open');
document.querySelector('#eleven-save').onclick=async()=>{
  const apiKey=document.querySelector('#eleven-key').value.trim();
  const englishVoice=document.querySelector('#eleven-voice-en').value.trim();
  const malayVoice=document.querySelector('#eleven-voice-ms').value.trim();
  const chineseVoice=document.querySelector('#eleven-voice-zh').value.trim();
  const spanishVoice=document.querySelector('#eleven-voice-es').value.trim();
  const italianVoice=document.querySelector('#eleven-voice-it').value.trim();
  const status=document.querySelector('#eleven-status');
  status.textContent='Connecting to ElevenLabs…';
  try{
    await invoke('eleven_config',{apiKey,englishVoice,malayVoice,chineseVoice,spanishVoice,italianVoice});
    elevenReady=true;setVoiceAlerts(true);
    azureReady=false;
    googleReady=false;
    status.textContent='ElevenLabs active · 5 language voices configured';
    elevenButton.classList.add('active');
    document.querySelector('#azure').classList.remove('active');
    document.querySelector('#google').classList.remove('active');
    document.querySelector('#eleven-key').value='';
    elevenModal.classList.remove('open');
  }catch(error){
    elevenReady=false;
    status.textContent=`Connection failed · ${String(error)}`;
  }
};
document.querySelectorAll('[data-eleven-test]').forEach(button=>button.onclick=async()=>{
  const language=button.dataset.elevenTest;
  const status=document.querySelector('#eleven-status');
  if(!elevenReady){status.textContent='Enter the API key and Voice ID, then enable ElevenLabs first.';return}
  status.textContent=`Testing ${button.textContent}…`;
  button.disabled=true;
  try{
    await playSpeech(await invoke('eleven_speak',{text:elevenTests[language],language}));
    status.textContent=`${button.textContent} test complete · ElevenLabs active`;
  }catch(error){
    status.textContent=`${button.textContent} test failed · ${String(error)}`;
  }finally{
    button.disabled=false;
  }
});
