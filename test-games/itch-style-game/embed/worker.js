self.onmessage = async () => {
  const data = await fetch('data/worker-data.json').then((response) => response.json());
  self.postMessage(data);
};
