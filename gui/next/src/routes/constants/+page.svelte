<!-- ================================================================== -->
<script>

// imports
// ------------------------------------------------------------------------
import { fade } from 'svelte/transition';
import { constant } from '#lib/api/constant.js';
import { connectionState } from '#lib/state/connection.svelte.js';
import { highlight, highlightState } from '#lib/state/highlight.svelte.js';
import { notificationsState } from '#lib/state/notifications.svelte.js';
import { can } from '#lib/scopes.js';

import Icon from '#lib/ui/Icon.svelte';


// properties
// ------------------------------------------------------------------------
// string used for filtering (string)
let filter = $state('');
// list of constants (array)
let items = $state([]);


// purpose:		loads the constants list
// returns:		resolves when the list is shown, or the failure is (promise)
// ------------------------------------------------------------------------
const load = () => constant.get()
  .then(response => { items = response; })
  .catch(error => { notificationsState.create('error', `Could not load the constants: ${error.message}`); });

load();


// purpose:		adds a .hidden property to each log item if not matching the string
// attributes:	string you want to filter the logs with (string)
// ------------------------------------------------------------------------
const isFiltered = (constant) => {
  if(constant.name.toLowerCase().indexOf(filter.toLowerCase()) === -1 && constant.value.toLowerCase().indexOf(filter.toLowerCase()) === -1){
    return true;
  } else {
    return false;
  }
};


// purpose:		updates the constant
// attributes:	string you want to filter the logs with (string)
//				index of the item that was changed (object)
// ------------------------------------------------------------------------
const update = async (event, itemIndex) => {
  event.preventDefault();

  const data = new FormData(event.target);
  const edit = await constant.edit(data);

  if(!edit.errors){
    items[itemIndex].changed = false;
    highlight('constant', edit.constant_set.name);
    notificationsState.create('success', `Constant ${edit.constant_set.name} updated`);
  } else {
    notificationsState.create('error', `Failed to update ${data.get('name')} constant`);
  }
};


const remove = async (event) => {
  event.preventDefault();

  if(confirm('Are you sure you want to delete this constant?')){

    const data = new FormData(event.target);
    const remove = await constant.delete(data);

    if(!remove.errors){
      notificationsState.create('success', `Constant ${remove.constant_unset.name} deleted`);
      await load();
    } else {
      notificationsState.create('error', `Failed to delete ${data.get('name')} constant`);
    }

  }
};


const create = async (event) => {
  event.preventDefault();

  const data = new FormData(event.target);
  const create = await constant.edit(data);

  if(!create.errors){
    event.target.reset();
    notificationsState.create('success', `Constant ${create.constant_set.name} created`);
    await load();
    highlight('constant', create.constant_set.name);
  } else {
    notificationsState.create('error', `Failed to create ${data.get('name')} constant`);
  }
}

</script>


<!-- ================================================================== -->
<style>

nav {
  width: 100%;
  padding: 1rem;
  display: flex;
  justify-content: space-between;
  align-items: center;
  position: sticky;
  top: 82px;
  z-index: 10;

  border-bottom: 1px solid var(--color-frame);
  background-color: rgba(var(--color-rgb-background), .8);
  backdrop-filter: blur(17px);
  -webkit-backdrop-filter: blur(17px);
}

  nav input {
    padding-inline-end: 2rem;
  }

  .clearFilter {
    padding: .5rem;
    position: relative;
    left: -2.3rem;

    cursor: pointer;
  }

  .clearFilter .label {
    position: absolute;
    left: -100vw;
  }

  .clearFilter:hover {
    color: var(--color-interaction);
  }


.create {
  max-width: 1150px;
  margin-inline: auto;
  margin-block-start: 2rem;
  padding: 1rem 3.6rem 1rem 5.2rem;

  border-radius: 1rem;
  background-color: var(--color-background);
}

.create form {
  display: grid;
  grid-template-columns: .7fr 1fr auto;
  align-items: center;
  gap: 1rem;
}

.create input[name="name"] {
  font-family: monospace;
  font-size: 1rem;
  font-weight: 600;
}

.create fieldset:last-of-type {
  margin-inline-start: .5em;
}

.create label {
  margin-block-end: .4em;
  display: block;
}

.create input {
  width: 100%;
}

.create .button {
  margin-inline-end: -1.6rem;

  align-self: end;
}


ul {
  max-width: 1100px;
  margin-inline: auto;
  margin-block-start: 2rem;
  padding-inline: 2rem;
}

li {
  margin-block-end: 1rem;

  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: .2rem;
}

  li.hidden {
    display: none;
  }


.delete {
  opacity: 0;

  transition: opacity .1s linear;
}

  li:hover .delete {
    opacity: 1;
  }

.delete button {
  padding: .7rem;

  cursor: pointer;

  color: var(--color-danger);
}

.delete .label {
  position: absolute;
  left: -100vw;
}


.edit {
  display: grid;
  grid-template-columns: .7fr 1fr auto;
  align-items: center;
  gap: 1rem;
}

.edit label {
  overflow: hidden;
  text-overflow: ellipsis;

  font-family: monospace;
  font-size: 1rem;
  font-weight: 600;
}

@font-face {
  font-family: 'password';
  font-style: normal;
  font-weight: 400;
  src: url(https://jsbin-user-assets.s3.amazonaws.com/rafaelcastrocouto/password.ttf);
  font-display: block;
}

.edit input {
  width: 100%;
  padding-inline-end: 3rem;

  font-family: 'password';
  line-height: 18px;
  letter-spacing: 1px;
  color: var(--color-text-secondary);
}

.edit input.exposed {
  font-family: var(--font-normal);
  letter-spacing: 0;
  color: var(--color-text);
}

.edit fieldset {
  position: relative;
}

.edit .toggleExposition {
  display: flex;
  align-items: center;
  position: absolute;
  right: .5em;
  top: 0;
  bottom: 0;

  cursor: pointer;

  opacity: 0;

  color: var(--color-text-secondary);

  transition: all .1s linear;
}

  .edit:hover .toggleExposition {
    opacity: 1;
  }

  .edit .toggleExposition:hover {
    color: var(--color-interaction);
  }

  .edit .toggleExposition .label {
    position: absolute;
    left: -100vw;
  }

.edit button[type="submit"] {
  opacity: 0;

  transition: opacity .1s linear;
}

  .edit button.needed {
    opacity: 1;
  }


.highlighted input {
  background-color: var(--color-highlight);
}


.noAccess {
  margin-block-start: 1rem;

  color: var(--color-text-secondary);
}
</style>



<!-- ================================================================== -->
<svelte:head>
  <title>Constants{connectionState.online?.MPKIT_URL ? ': ' + connectionState.online.MPKIT_URL.replace('https://', '') : ''}</title>
</svelte:head>

<div class="container">

  <nav>
    <form>
      <label for="filter">Find:</label>
      <input type="text" id="filter" bind:value={filter} autofocus>
      {#if filter}
        <button class="clearFilter" onclick={() => filter = ''}>
          <span class="label">Clear filter</span>
          <Icon icon="x" size=12 />
        </button>
      {/if}
    </form>
  </nav>

  {#if can(connectionState.online, 'instance:constants:write')}
  <section class="create">
    <form onsubmit={create}>
      <fieldset>
        <label for="newName">Name</label>
        <input type="text" name="name" id="newName" placeholder="MY_NEW_CONSTANT">
      </fieldset>
      <fieldset>
        <label for="newValue">Value</label>
        <input type="text" name="value" id="newValue">
      </fieldset>
      <button class="button">
        Add
        <Icon icon="arrowRight" />
      </button>
    </form>
  </section>
  {/if}

  {#if !can(connectionState.online, 'instance:constants:read')}
  <p class="noAccess">This token does not have the instance:constants:read scope, so the constants of this instance cannot be shown.</p>
  {/if}

  <ul>

    {#each items as item, index (item.name)}
      <li class:hidden={filter && isFiltered(item)} class:highlighted={highlightState.constant === item.name} in:fade={{ duration: 100, delay: 10 * index }}>
        {#if can(connectionState.online, 'instance:constants:write')}
        <form class="delete" onsubmit={remove}>
          <input type="hidden" name="name" value={item.name}>
          <button type="submit" title="Delete constant">
            <span class="label">Delete constant</span>
            <Icon icon="x" size="14" />
          </button>
        </form>
        {/if}
        <form class="edit" onsubmit={event => update(event, index)}>
          <label for={item.name}>{item.name}</label>
          <input type="hidden" name="name" value={item.name}>
          <fieldset>
            <input class:exposed={item.exposed} disabled={!item.exposed} readonly={!can(connectionState.online, 'instance:constants:write')} name="value" value={item.value} id={item.name} oninput={() => item.changed = true}>
            <button
              type="button"
              class="toggleExposition"
              title={item.exposed ? 'Hide value' : 'Show value'}
              onclick={() => item.exposed = item.exposed ? false : true}
            >
              <span class="label">
                {item.exposed ? 'Hide value' : 'Show value'}
              </span>
              <Icon icon={item.exposed ? 'eyeStriked' : 'eye'} />
            </button>
          </fieldset>
          {#if can(connectionState.online, 'instance:constants:write')}
          <button type="submit" class="button" class:needed={items[index].changed}>Save</button>
          {/if}
        </form>
      </li>
    {/each}

  </ul>

</div>
