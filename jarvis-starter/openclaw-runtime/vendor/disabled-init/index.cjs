// The isolated runtime does not scaffold packages. Never evaluate npm init templates.
module.exports = async function disabledInit() {
  throw new Error('npm init is disabled in the ASTINUS runtime.');
};
