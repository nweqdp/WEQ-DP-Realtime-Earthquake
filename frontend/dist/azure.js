const azureButton=document.querySelector('#azure');
const azureModal=document.querySelector('#azure-modal');
const azureTests={
  en:'Earthquake information. Magnitude five point zero near California. Hypocenter depth thirty kilometers. Source USGS.',
  ms:'Data Gempa Bumi. Gempa bumi dengan magnitud lima perpuluhan sifar berlaku di Nusa Tenggara Timur. Kedalaman hiposenter ialah tiga puluh kilometer. Sumber BMKG.',
  zh:'地震資訊，四川省發生了一次規模四點零的地震。震源深度十五點六公里。',
  es:'Preliminar. Sismo de magnitud cinco coma cero en México. Profundidad del hipocentro treinta kilómetros. Fuente SSN.',
  it:"Informazioni sul terremoto. Un terremoto di magnitudo cinque virgola zero è avvenuto a Paola, Cosenza, Italia. La profondità dell'ipocentro è di trenta chilometri. Fonte INGV."
};

azureButton.onclick=()=>azureModal.classList.add('open');
document.querySelector('#azure-cancel').onclick=()=>azureModal.classList.remove('open');
document.querySelector('#azure-save').onclick=async()=>{
  const apiKey=document.querySelector('#azure-key').value.trim();
  const region=document.querySelector('#azure-region').value.trim().toLowerCase();
  const englishVoice=document.querySelector('#azure-voice-en').value;
  const malayVoice=document.querySelector('#azure-voice-ms').value;
  const chineseVoice=document.querySelector('#azure-voice-zh').value;
  const spanishVoice=document.querySelector('#azure-voice-es').value;
  const italianVoice=document.querySelector('#azure-voice-it').value;
  const status=document.querySelector('#azure-status');
  if(!apiKey||!region){status.textContent='Enter Azure KEY 1 and the region identifier.';return}
  status.textContent='Validating Azure Speech and all five voices…';
  try{
    await invoke('azure_config',{apiKey,region,englishVoice,malayVoice,chineseVoice,spanishVoice,italianVoice});
    azureReady=true;googleReady=false;elevenReady=false;setVoiceAlerts(true);
    status.textContent='Azure Speech active · alerts enabled · EN · MS · 中文 · ES · IT';
    azureButton.classList.add('active');
    document.querySelector('#google').classList.remove('active');
    document.querySelector('#eleven').classList.remove('active');
    document.querySelector('#azure-key').value='';
  }catch(error){azureReady=false;status.textContent=`Connection failed · ${errorText(error)}`}
};

document.querySelectorAll('[data-azure-test]').forEach(button=>button.onclick=async()=>{
  const language=button.dataset.azureTest,status=document.querySelector('#azure-status');
  if(!azureReady){status.textContent='Enable Azure Speech first.';return}
  status.textContent=`Testing ${button.textContent}…`;button.disabled=true;
  try{await playSpeech(await invoke('azure_speak',{text:azureTests[language],language}),'audio/mpeg');status.textContent=`${button.textContent} test complete · Azure Speech active`}
  catch(error){status.textContent=`${button.textContent} test failed · ${errorText(error)}`}
  finally{button.disabled=false}
});
